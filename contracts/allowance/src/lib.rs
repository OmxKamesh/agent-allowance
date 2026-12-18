//! Agent Allowance: a Stellar wallet an AI agent can spend from, but only
//! inside rules the owner sets.
//!
//! * per-call cap: no single payment above this amount
//! * daily budget: total spend per UTC day
//! * merchant allowlist: the agent can only pay addresses the owner approved
//! * approval threshold: payments above it wait for the owner's approval
//! * pause switch: the owner can freeze the agent at any time
//!
//! Funds sit in this contract. The owner deposits and can always withdraw.
//! Every payment, request, approval and policy change emits an event, which
//! the dashboard reads to show the agent's spending.
#![no_std]
#![allow(deprecated)]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env, String,
};

const DAY: u64 = 86_400;
const BUMP_LOW: u32 = 17_280; // ~1 day of ledgers
const BUMP_HIGH: u32 = 518_400; // ~30 days of ledgers

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    Paused = 3,
    InvalidAmount = 4,
    MerchantNotAllowed = 5,
    OverPerCallCap = 6,
    OverDailyBudget = 7,
    RequestNotFound = 8,
    InvalidPolicy = 9,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Policy {
    pub daily_limit: i128,
    pub per_call_cap: i128,
    pub approval_threshold: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Request {
    pub id: u32,
    pub merchant: Address,
    pub amount: i128,
    pub memo: String,
    pub created_at: u64,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum PayOutcome {
    Paid(i128),
    PendingApproval(u32),
}

#[contracttype]
#[derive(Clone)]
enum Key {
    Owner,
    Agent,
    Token,
    Policy,
    Paused,
    NextId,
    Merchant(Address),
    Spent(u64),
    Request(u32),
}

fn bump(env: &Env) {
    env.storage().instance().extend_ttl(BUMP_LOW, BUMP_HIGH);
}

fn get<V: soroban_sdk::TryFromVal<Env, soroban_sdk::Val>>(env: &Env, k: &Key) -> Result<V, Error> {
    env.storage().instance().get(k).ok_or(Error::NotInitialized)
}

fn today(env: &Env) -> u64 {
    env.ledger().timestamp() / DAY
}

fn spent_on(env: &Env, day: u64) -> i128 {
    env.storage().temporary().get(&Key::Spent(day)).unwrap_or(0)
}

fn add_spent(env: &Env, amount: i128) {
    let day = today(env);
    let k = Key::Spent(day);
    let total = spent_on(env, day) + amount;
    env.storage().temporary().set(&k, &total);
    env.storage().temporary().extend_ttl(&k, BUMP_LOW * 2, BUMP_LOW * 2);
}

fn check_policy(p: &Policy) -> Result<(), Error> {
    if p.daily_limit <= 0 || p.per_call_cap <= 0 || p.approval_threshold < 0 || p.per_call_cap > p.daily_limit {
        return Err(Error::InvalidPolicy);
    }
    Ok(())
}

fn owner(env: &Env) -> Result<Address, Error> {
    let o: Address = get(env, &Key::Owner)?;
    o.require_auth();
    Ok(o)
}

fn transfer_out(env: &Env, to: &Address, amount: i128) -> Result<(), Error> {
    let t: Address = get(env, &Key::Token)?;
    token::Client::new(env, &t).transfer(&env.current_contract_address(), to, &amount);
    Ok(())
}

#[contract]
pub struct AgentAllowance;

#[contractimpl]
impl AgentAllowance {
    /// Set up the wallet. `token` is a Stellar Asset Contract (XLM or USDC).
    pub fn init(env: Env, owner: Address, agent: Address, token: Address, policy: Policy) -> Result<(), Error> {
        if env.storage().instance().has(&Key::Owner) {
            return Err(Error::AlreadyInitialized);
        }
        owner.require_auth();
        check_policy(&policy)?;
        let s = env.storage().instance();
        s.set(&Key::Owner, &owner);
        s.set(&Key::Agent, &agent);
        s.set(&Key::Token, &token);
        s.set(&Key::Policy, &policy);
        s.set(&Key::Paused, &false);
        s.set(&Key::NextId, &1u32);
        bump(&env);
        env.events().publish((symbol_short!("init"), owner), (agent, token));
        Ok(())
    }

    /// Anyone (usually the owner) tops up the wallet.
    pub fn deposit(env: Env, from: Address, amount: i128) -> Result<(), Error> {
        from.require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let t: Address = get(&env, &Key::Token)?;
        token::Client::new(&env, &t).transfer(&from, &env.current_contract_address(), &amount);
        bump(&env);
        env.events().publish((symbol_short!("deposit"), from), amount);
        Ok(())
    }

    /// The agent pays a merchant. Small payments go straight through; payments
    /// above the approval threshold are parked for the owner.
    pub fn pay(env: Env, merchant: Address, amount: i128, memo: String) -> Result<PayOutcome, Error> {
        let agent: Address = get(&env, &Key::Agent)?;
        agent.require_auth();
        let paused: bool = get(&env, &Key::Paused)?;
        if paused {
            return Err(Error::Paused);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if !Self::is_allowed(env.clone(), merchant.clone()) {
            return Err(Error::MerchantNotAllowed);
        }
        let p: Policy = get(&env, &Key::Policy)?;
        if amount > p.per_call_cap {
            return Err(Error::OverPerCallCap);
        }
        if spent_on(&env, today(&env)) + amount > p.daily_limit {
            return Err(Error::OverDailyBudget);
        }
        bump(&env);
        if amount > p.approval_threshold {
            let id: u32 = get(&env, &Key::NextId)?;
            let req = Request { id, merchant: merchant.clone(), amount, memo, created_at: env.ledger().timestamp() };
            let k = Key::Request(id);
            env.storage().persistent().set(&k, &req);
            env.storage().persistent().extend_ttl(&k, BUMP_LOW, BUMP_HIGH);
            env.storage().instance().set(&Key::NextId, &(id + 1));
            env.events().publish((symbol_short!("request"), merchant), (id, amount));
            return Ok(PayOutcome::PendingApproval(id));
        }
        transfer_out(&env, &merchant, amount)?;
        add_spent(&env, amount);
        env.events().publish((symbol_short!("paid"), merchant), (amount, memo));
        Ok(PayOutcome::Paid(amount))
    }

    /// Owner approves a parked payment. The daily budget is checked again.
    pub fn approve(env: Env, id: u32) -> Result<(), Error> {
        owner(&env)?;
        let k = Key::Request(id);
        let req: Request = env.storage().persistent().get(&k).ok_or(Error::RequestNotFound)?;
        let p: Policy = get(&env, &Key::Policy)?;
        if spent_on(&env, today(&env)) + req.amount > p.daily_limit {
            return Err(Error::OverDailyBudget);
        }
        transfer_out(&env, &req.merchant, req.amount)?;
        add_spent(&env, req.amount);
        env.storage().persistent().remove(&k);
        bump(&env);
        env.events().publish((symbol_short!("approved"), req.merchant), (id, req.amount));
        Ok(())
    }

    /// Owner turns down a parked payment.
    pub fn reject(env: Env, id: u32) -> Result<(), Error> {
        owner(&env)?;
        let k = Key::Request(id);
        let req: Request = env.storage().persistent().get(&k).ok_or(Error::RequestNotFound)?;
        env.storage().persistent().remove(&k);
        bump(&env);
        env.events().publish((symbol_short!("rejected"), req.merchant), (id, req.amount));
        Ok(())
    }

    pub fn set_policy(env: Env, policy: Policy) -> Result<(), Error> {
        owner(&env)?;
        check_policy(&policy)?;
        env.storage().instance().set(&Key::Policy, &policy);
        bump(&env);
        env.events().publish((symbol_short!("policy"),), policy);
        Ok(())
    }

    pub fn allow_merchant(env: Env, merchant: Address, allowed: bool) -> Result<(), Error> {
        owner(&env)?;
        let k = Key::Merchant(merchant.clone());
        if allowed {
            env.storage().persistent().set(&k, &true);
            env.storage().persistent().extend_ttl(&k, BUMP_LOW, BUMP_HIGH);
        } else {
            env.storage().persistent().remove(&k);
        }
        bump(&env);
        env.events().publish((symbol_short!("merchant"), merchant), allowed);
        Ok(())
    }

    pub fn set_agent(env: Env, agent: Address) -> Result<(), Error> {
        owner(&env)?;
        env.storage().instance().set(&Key::Agent, &agent);
        bump(&env);
        env.events().publish((symbol_short!("agent"),), agent);
        Ok(())
    }

    pub fn set_paused(env: Env, paused: bool) -> Result<(), Error> {
        owner(&env)?;
        env.storage().instance().set(&Key::Paused, &paused);
        bump(&env);
        env.events().publish((symbol_short!("paused"),), paused);
        Ok(())
    }

    pub fn withdraw(env: Env, to: Address, amount: i128) -> Result<(), Error> {
        owner(&env)?;
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        transfer_out(&env, &to, amount)?;
        bump(&env);
        env.events().publish((symbol_short!("withdraw"), to), amount);
        Ok(())
    }

    // ---- read-only views ----
    pub fn policy(env: Env) -> Result<Policy, Error> {
        get(&env, &Key::Policy)
    }
    pub fn owner_of(env: Env) -> Result<Address, Error> {
        get(&env, &Key::Owner)
    }
    pub fn agent(env: Env) -> Result<Address, Error> {
        get(&env, &Key::Agent)
    }
    pub fn is_paused(env: Env) -> Result<bool, Error> {
        get(&env, &Key::Paused)
    }
    pub fn is_allowed(env: Env, merchant: Address) -> bool {
        env.storage().persistent().get(&Key::Merchant(merchant)).unwrap_or(false)
    }
    pub fn spent_today(env: Env) -> i128 {
        spent_on(&env, today(&env))
    }
    pub fn remaining_today(env: Env) -> Result<i128, Error> {
        let p: Policy = get(&env, &Key::Policy)?;
        Ok((p.daily_limit - spent_on(&env, today(&env))).max(0))
    }
    pub fn request(env: Env, id: u32) -> Option<Request> {
        env.storage().persistent().get(&Key::Request(id))
    }
    pub fn balance(env: Env) -> Result<i128, Error> {
        let t: Address = get(&env, &Key::Token)?;
        Ok(token::Client::new(&env, &t).balance(&env.current_contract_address()))
    }
}

#[cfg(test)]
mod test;
