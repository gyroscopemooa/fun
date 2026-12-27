-- Run once before setting PLAY_SALES_ENABLED=true.
-- manytool_play_test_permissions.sql only lets the API write 'play-test:' wallets.
-- This adds real wallets, and the ledger columns the refund sync reads.
begin;

create policy manytool_play_sales_wallet_insert on manytool_credits.wallets
  for insert to manytool_api_login with check (email not like 'play-test:%');
create policy manytool_play_sales_wallet_update on manytool_credits.wallets
  for update to manytool_api_login
  using (email not like 'play-test:%') with check (email not like 'play-test:%');

create policy manytool_play_sales_ledger_insert on manytool_credits.ledger
  for insert to manytool_api_login with check (email not like 'play-test:%');

grant select (id, email) on manytool_credits.ledger to manytool_api_login;
create policy manytool_play_ledger_select on manytool_credits.ledger
  for select to manytool_api_login using (true);

commit;
