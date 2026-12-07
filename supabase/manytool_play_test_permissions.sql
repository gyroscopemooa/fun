begin;

grant insert (email, balance), update (balance) on manytool_credits.wallets to manytool_api_login;
create policy manytool_play_test_wallet_insert on manytool_credits.wallets
  for insert to manytool_api_login with check (email like 'play-test:%');
create policy manytool_play_test_wallet_update on manytool_credits.wallets
  for update to manytool_api_login using (email like 'play-test:%') with check (email like 'play-test:%');

grant insert on manytool_credits.ledger to manytool_api_login;
create policy manytool_play_test_ledger_insert on manytool_credits.ledger
  for insert to manytool_api_login with check (email like 'play-test:%');

grant select, insert (token_hash, email, product_id, credits, created), update (consumed, voided)
  on manytool_credits.play_purchases to manytool_api_login;
create policy manytool_play_test_purchases on manytool_credits.play_purchases
  for all to manytool_api_login using (true) with check (true);

commit;
