#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::testutils::{Address as _, Ledger};
use soroban_sdk::{token::StellarAssetClient, token::TokenClient, Address, Env, String};

struct Setup<'a> {
    env: Env,
    c: AgentAllowanceClient<'a>,
    token: TokenClient<'a>,
    owner: Address,
    merchant: Address,
}

fn setup() -> Setup<'static> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(1_800_000_000);
    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let merchant = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(owner.clone());
    let token = TokenClient::new(&env, &sac.address());
    StellarAssetClient::new(&env, &sac.address()).mint(&owner, &1_000_000);
    let id = env.register(AgentAllowance, ());
    let c = AgentAllowanceClient::new(&env, &id);
    c.init(&owner, &agent, &sac.address(), &Policy { daily_limit: 1000, per_call_cap: 400, approval_threshold: 200 });
    c.deposit(&owner, &5000);
    c.allow_merchant(&merchant, &true);
    Setup { env, c, token, owner, merchant }
}

fn memo(env: &Env) -> String {
    String::from_str(env, "api call")
}

#[test]
fn small_payment_goes_through() {
    let s = setup();
    let r = s.c.pay(&s.merchant, &150, &memo(&s.env));
    assert_eq!(r, PayOutcome::Paid(150));
    assert_eq!(s.token.balance(&s.merchant), 150);
    assert_eq!(s.c.spent_today(), 150);
    assert_eq!(s.c.remaining_today(), 850);
    assert_eq!(s.c.balance(), 4850);
}

#[test]
fn unknown_merchant_is_blocked() {
    let s = setup();
    let stranger = Address::generate(&s.env);
    let r = s.c.try_pay(&stranger, &10, &memo(&s.env));
    assert_eq!(r, Err(Ok(Error::MerchantNotAllowed)));
}

#[test]
fn per_call_cap_is_enforced() {
    let s = setup();
    let r = s.c.try_pay(&s.merchant, &401, &memo(&s.env));
    assert_eq!(r, Err(Ok(Error::OverPerCallCap)));
}

#[test]
fn daily_budget_is_enforced_and_resets_next_day() {
    let s = setup();
    for _ in 0..5 {
        s.c.pay(&s.merchant, &200, &memo(&s.env));
    }
    assert_eq!(s.c.spent_today(), 1000);
    assert_eq!(s.c.try_pay(&s.merchant, &1, &memo(&s.env)), Err(Ok(Error::OverDailyBudget)));
    s.env.ledger().set_timestamp(1_800_000_000 + 86_400);
    assert_eq!(s.c.spent_today(), 0);
    assert_eq!(s.c.pay(&s.merchant, &100, &memo(&s.env)), PayOutcome::Paid(100));
}

#[test]
fn large_payment_waits_for_owner_then_approve_pays() {
    let s = setup();
    let r = s.c.pay(&s.merchant, &300, &memo(&s.env));
    assert_eq!(r, PayOutcome::PendingApproval(1));
    assert_eq!(s.token.balance(&s.merchant), 0);
    assert_eq!(s.c.request(&1).unwrap().amount, 300);
    s.c.approve(&1);
    assert_eq!(s.token.balance(&s.merchant), 300);
    assert_eq!(s.c.spent_today(), 300);
    assert!(s.c.request(&1).is_none());
}

#[test]
fn reject_removes_request_without_paying() {
    let s = setup();
    s.c.pay(&s.merchant, &300, &memo(&s.env));
    s.c.reject(&1);
    assert!(s.c.request(&1).is_none());
    assert_eq!(s.token.balance(&s.merchant), 0);
    assert_eq!(s.c.try_approve(&1), Err(Ok(Error::RequestNotFound)));
}

#[test]
fn approve_rechecks_daily_budget() {
    let s = setup();
    s.c.pay(&s.merchant, &300, &memo(&s.env)); // pending id 1
    for _ in 0..4 {
        s.c.pay(&s.merchant, &200, &memo(&s.env));
    }
    assert_eq!(s.c.try_approve(&1), Err(Ok(Error::OverDailyBudget)));
}

#[test]
fn pause_freezes_agent() {
    let s = setup();
    s.c.set_paused(&true);
    assert_eq!(s.c.try_pay(&s.merchant, &10, &memo(&s.env)), Err(Ok(Error::Paused)));
    s.c.set_paused(&false);
    assert_eq!(s.c.pay(&s.merchant, &10, &memo(&s.env)), PayOutcome::Paid(10));
}

#[test]
fn owner_can_withdraw_and_change_policy() {
    let s = setup();
    s.c.withdraw(&s.owner, &1000);
    assert_eq!(s.c.balance(), 4000);
    s.c.set_policy(&Policy { daily_limit: 50, per_call_cap: 50, approval_threshold: 50 });
    assert_eq!(s.c.try_pay(&s.merchant, &60, &memo(&s.env)), Err(Ok(Error::OverPerCallCap)));
    assert_eq!(
        s.c.try_set_policy(&Policy { daily_limit: 10, per_call_cap: 50, approval_threshold: 0 }),
        Err(Ok(Error::InvalidPolicy))
    );
}

#[test]
fn removing_merchant_blocks_it() {
    let s = setup();
    s.c.allow_merchant(&s.merchant, &false);
    assert_eq!(s.c.try_pay(&s.merchant, &10, &memo(&s.env)), Err(Ok(Error::MerchantNotAllowed)));
}

#[test]
fn cannot_init_twice() {
    let s = setup();
    let x = Address::generate(&s.env);
    assert_eq!(
        s.c.try_init(&x, &x, &x, &Policy { daily_limit: 1, per_call_cap: 1, approval_threshold: 0 }),
        Err(Ok(Error::AlreadyInitialized))
    );
}

#[test]
fn agent_auth_is_required_for_pay() {
    let env = Env::default();
    let owner = Address::generate(&env);
    let agent = Address::generate(&env);
    let merchant = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(owner.clone());
    let id = env.register(AgentAllowance, ());
    let c = AgentAllowanceClient::new(&env, &id);
    env.mock_all_auths();
    c.init(&owner, &agent, &sac.address(), &Policy { daily_limit: 100, per_call_cap: 100, approval_threshold: 100 });
    c.allow_merchant(&merchant, &true);
    StellarAssetClient::new(&env, &sac.address()).mint(&id, &100);
    c.pay(&merchant, &10, &String::from_str(&env, "x"));
    let auths = env.auths();
    assert_eq!(auths.last().unwrap().0, agent);
}
