# Management-console mutations

## Mail delivery

Registration settings accept an ordered list of one or two distinct providers. Selecting one pauses the other for new reservations. Restore either two-provider order to resume. Required verification needs a configured verification template when switching to one provider. Check each purpose in the mail capacity tab before saving. The tab reports UTC-day counts for accepted, failed, uncertain and pending sends. Local configuration cannot confirm provider credentials or recipient delivery.

Only an unconfigured purpose or insufficient Brevo quota can select another provider before sending. Existing reservations keep their provider. SES uses one SDK attempt and a ten-second application deadline. A timeout leaves delivery uncertain and never causes a cross-provider resend. Restore a two-provider order before rolling back to a build that requires both entries.

Management-console profile mutations use optimistic concurrency. The client
sends `expected_updated_at`, the handler checks it against the current profile,
and the storage transaction checks it again while holding the profile row lock.
Keep both checks so an administrator cannot overwrite a newer change.

## Console workflows

`/admin` keeps the existing section URLs and uses the same permission model in
V2.5, V3 Alpha and V3 Beta. Start at 总览 for outstanding feedback, risk reviews
and abnormal jobs. Operators can also search permitted destinations in the
sidebar. Enter opens a unique match and Escape clears the search. On small
screens, open the current section name to switch tasks.

- **Operations**. Use the reporting period to open the corresponding user list.
  Pending observations, unavailable values and incomplete comparisons have
  separate explanations. Daily detail remains available below the trend. The
  CDK distribution and site risk totals require the site summary response.
  A page of filtered records cannot establish site totals.
- **Support**. Follow an account from feedback or a linked CDK, select a profile,
  then open its tasks or audit records. Audit links use `target_type=user` or
  `target_type=profile` with `target_id`. The console retains visited sections
  in memory during the session. Browser Back restores the originating URL.
  Access to the destination and its sensitive data is checked independently.
- **Batch work**. Select records on the current page. Changes to list filters or
  pages clear the selection. Review the eligible targets and skipped count
  before confirming. Partial success leaves failed IDs selected for review.
  When a write succeeds and the following read fails, refresh and verify the
  result before retrying. The dead-letter list shows up to 50 recent records.
  Discarding all pending entries includes records outside this list.
- **Configuration**. Check the combined changes before saving switches or
  test plans. A version conflict keeps the draft available for comparison.
  Copy any changes you need before reloading the current server version.
  Announcement drafts are local to the browser. Publishing updates the banner
  and announcements together.

## Tool availability

Supported tools and model assistants offer three states under 功能开关. Open
allows normal use. Hide removes the entry and shows the default unavailable
message on a direct visit. Pause keeps the entry and shows the administrator's
public explanation while blocking new operations. A disabled parent hides its
child's pause notice until the parent reopens. Enter up to 280 characters of
public information, such as the affected operation and what users can do next.
Schedule explanation keeps its separate avatar preference and continues to serve
saved explanations while new generation is paused.

The pause notices are stored with the existing versioned feature settings.
Saving the draft applies the switch and its explanation together.

Under 功能开关 → 公开工具, administrators can pause saved-schedule comparison,
manual scheduling, cultivation projects, cultivation recommendations, LMD and
EXP ratio, and material demand trends independently. The public tools switch
controls the directory and its tools. Schedule comparison and manual simulation
also require scheduling and an eligible account profile. The cultivation API
applies the switch for the requested calculation mode before loading account
data. Operator training with manually entered resources is available while the
LMD and EXP ratio switch is on.

Legacy settings with manual scheduling or cultivation recommendations turned
off start with saved-schedule comparison or cultivation projects turned off,
respectively. Saving the settings persists each switch separately. Existing
schedules, jobs and cultivation targets are preserved when a switch is closed.

## Account feature rollouts

Feature switches, test plans and AI settings validate the provider configuration under the same database lock before enabling a model. Missing connection details, credentials or supplier pricing block the entire change. Operators can still save a plan without enabling it, edit audiences or disable a feature. Account eligibility and per-service credit prices remain separate checks.

Under 站点管理 → 测试计划 (`/admin/test-plans`), create a named plan, search
existing accounts by email or user ID, and select one or more features. The
separate 功能开关 page controls global availability and pause notices. Selecting a
feature sets its audience; ordinary plan saves preserve global switches. If an
active plan contains closed features, use 开启所选功能并保存 after entering a
reason. The confirmation lists the switches being opened; the switches, all plan
drafts, derived audiences and audit save in one transaction, so opening a feature
cannot briefly expose it outside its test audience. Only features selected by an
active plan may be opened this way. Parent switches, parent audiences and service
requirements still apply; global pause remains available in 功能开关. The editor
distinguishes a closed feature from a closed parent. Account
search uses the plan endpoint and returns only IDs, emails and account status,
with the standard 25/50/100 page sizes. Selected accounts remain identifiable by
email after reload; frozen accounts cannot be newly added.

V3 Alpha 界面 and V3 Beta 界面 are independent switches under 页面. Both
start off, including on sites with older settings. For a private trial, select
the version and accounts in 测试计划 and use 开启所选功能并保存. Turning on a
version in 功能开关 without an audience restriction makes it available to
everyone, including guests. Each version depends on 全站业务 and applies across
the workspace, standalone pages and management console. The browser falls back
to V2.5 while the selected version is unavailable and keeps the saved choice.
The versions share the same data and API permissions.

A plan can be 测试中, 已暂停 or 已全量开放. Active plans grant their users access;
paused plans keep their members and features but grant no access. A feature
remains restricted while any active or paused plan includes it. Its audience is
the union of users in active plans. Releasing a plan or removing its last feature
restriction restores all-account access, subject to the global switches and
existing rights; the editor lists the affected features and requires confirmation
before saving. Released plans retain their members and can resume testing.
Existing per-feature audiences become plans without changing their access or
retained members.

Each plan supports up to 500 accounts, and each feature's combined active
audience supports up to 500 accounts. An empty restricted audience opens the
feature to nobody. Membership covers every profile owned by that website
account; administrator status grants no implicit membership. Global registration
and public QQ group announcements retain their existing controls.

A selected account must also satisfy parent feature audiences, profile rights,
and the existing service conditions. Model assistants additionally require AI
credit access to start a paid request; use the existing balance management to
issue test credits. Normal points, request limits, concurrent use limits and
site spending budgets still apply. The editor flags selected accounts that
lack parent availability or AI credit access.

Accounts outside the audience have no entry and receive `feature_access_denied`
on direct API access. Revocation blocks both new operations and saved content,
including history, results returned through other modules, and corresponding
personal data export fields. Data remains under its existing retention rules.
Exports keep the account safety entry and identify omitted sections through
`restricted_fields`; restoration uses the account's current rights. Deleting
an account removes its IDs from feature audiences and advances the settings
revision.

Releasing or pausing a plan, and pausing or closing a global feature, preserves
the selected accounts. Explicit removal, plan deletion or account deletion removes
membership; account deletion also cleans paused and released plans. While a
global feature is paused, its existing historical-read rules still apply to
audience members; nonmembers cannot use pause to read history. A paused test
plan grants no membership.
Selected users see an 内测 badge. Guests can sign in before eligibility is
checked, including when the site, workspace or login audience is restricted.
Password recovery, logout, account deletion and the management console retain
their existing access rules.

Saved settings govern subsequent server requests immediately. The browser
refreshes on navigation, window focus, reload and identity changes, and clears
restricted cached content after receiving the new state. There is no live push.
Started model calls finish and settle normally; failure refunds and actual
provider spending remain unchanged, and a revoked user cannot read the final
response. Content already delivered to a browser or download cannot be recalled.
Automatic attendance and personal QQ operations use the owning website account;
revocation stops new work while retaining settings. Shared site data refreshes
remain global, with access checked when users read them.

Plan reads, account search and writes through `/api/admin/feature-test-plans`
require `admin_manage`. `GET` reads the plans; `PUT` saves all plan drafts with a reason and
`expected_revision`, shared with feature switches and AI configuration. Plans,
derived audiences and the `feature.test_plans.update` audit commit together in
the existing feature-settings JSON record. Switch changes use
`feature.settings.update` and preserve the plans. AI configuration changes also
preserve plans and audiences. A stale draft receives a conflict; the editor keeps
the draft and requires explicit reload before another save. Other failures keep
all input for retry. Switching admin sections keeps unsaved drafts in memory;
reloading the browser requires a warning and loses unsaved input.

## Risk cleanup history

Migrate to `2026-12-28.2` and upgrade every maintenance process before relying on the new counters. The console requests `purge=1` after the API upgrade. Earlier readers retain the original response. The last successful batch includes zero deletions. The peak covers successful batches observed since the upgrade. A lock conflict or rollback leaves both values unchanged. Collection and evaluation have separate timestamps.

## Historical billing reconciliation

Personal and commercial metered scheduling are retired. Keep quotes and commercial administration closed. The reconciliation job still checks historical reservations and includes pending AI usage in the reserved balance. Check the operational API independently of AI credit availability.

1. With `sensitive_data_view`, use `GET /api/admin/billing-reconciliation` for the oldest 50 pending cases. Use `?id=<case UUID>` to verify a specific case, including a previous resolution. Compare the job, reservation and amount with the original ledger and support evidence.
2. Leave disputes, incomplete work, missing records and uncertain amounts pending. After independent review, a recently authenticated `user_manage` operator with Root approval can close a terminal mismatch through `POST /api/admin/billing-reconciliation`. Send `id`, the exact returned `last_seen_at` as `expected_last_seen_at`, a `reason` referencing the evidence, and `root_password` through the authenticated session. Keep credentials out of logs and evidence.
3. A successful closure records `billing.case.resolve` in the same transaction. It changes only the case and audit record. No credit, debit, refund or reversal follows. On 409 or a lost response, read the case again before acting. The same mismatch will not open another case.

## Detail retention and disputes

Use `/api/admin/detail-retention` with the normal same-origin administrator session. `GET` requires `sensitive_data_view`. A recent login and `admin_manage` are required for every `POST`. Send JSON and supply a reason identifying the support case, without copying personal data. Each change and its `detail_retention.hold`, `detail_retention.release` or `detail_retention.configure` audit commit together.

1. Look up `GET /api/admin/detail-retention?kind=letter&id=<letter ID>`. Use `quote` with the quote ID, `event` with the decimal event ID as a string, or `letter` with the dead-letter ID. Use identifiers from the case or an authorized read of the corresponding source table. For a job ID, find its letter in the optimization console. Check `managed`, `due_at`, `details_cleared_at` and `holds`. The earliest deadline can pass while dependencies still prevent removal. Historical rows are outside this policy.
2. For each dispute and each affected record, generate a fresh UUID, save it with the case and post `{"action":"hold","kind":"letter","id":"<letter ID>","hold_id":"<UUID>","reason":"<case reference and reason>"}`. Confirm that `holds` contains the UUID. Hold additional related quotes or events separately. The database blocks deletion of a frozen source, including account and profile cascades.
3. After resolution, post the same target and UUID with `action` set to `release` and the resolution reason. Other holds remain. Releasing the last hold restores eligibility under the original deadline. A 409 or lost response requires a fresh lookup. Never reuse a released UUID. A completed deletion cannot be undone by placing a hold.
4. To pause these three cleanup operations across processes, read `GET /api/admin/detail-retention` and post `{"action":"configure","enabled":false,"expected_revision":1,"reason":"<incident reference and reason>"}` using the returned revision. Re-read before resuming with `enabled` set to `true`. A change waits for an already locked batch to finish. Existing holds survive either switch.

The [retention schedule and read-only checks](operations-overview.md#短期报价权益事件和死信的留存核对) cover the three deadlines. After cleanup the console keeps the resolution, removes the original detail controls and returns HTTP 410 for detail and download requests. Previously downloaded copies remain outside the service.

## CDK issuance and lost responses

The [profile plan mapping](../shared/profile-plans.ts) associates each existing duration code with its [catalog SKU](../product/catalog.json). Issuance, redemption, renewal and pricing share the term, included comparisons and archive allowance. Missing legacy duration codes retain the lifetime default. Absolute expiries still apply. An unrecognized explicit code blocks redemption and authorization.

Before introducing a term, deploy compatible readers on every node and verify the rollback build can read it. Stop issuing new terms before rollback and retain compatible readers for outstanding cards. Keep sold terms stable. Changes to existing grants require a versioned fulfillment definition before issuance.

Copy or download the codes as soon as they appear. Keep the batch ID with the delivery record. The issuing administrator can check the batch again after a recent login. The current tab retains the ID across reloads. It stores no codes. The receipt lists short identifiers and current statuses. A missing receipt can mean that the original request is still running. Retry with the same ID. A changed request for an issued batch returns 409.

If the codes were lost, check delivery and redemption first. An unused code can already have been sold. After explicit confirmation and a reason, the issuing administrator can void all codes in that batch that are still unused. A concurrent redemption that claimed a code first keeps it. Review the final count and issue any necessary replacements separately. Do not replace redeemed codes. Both issuance and voiding are audited. The batch ID identifies one request and does not identify an external order.

Migrate to `2026-12-27.3` before enabling the new console. `POST /api/admin/cdk` requires a UUID `operation_id` for more than one code. The console sends it even for a single code. Legacy single-code requests without an ID have no recovery receipt. `GET /api/admin/cdk?view=batch&operation_id=…` requires the original administrator and a recent login. Receipts survive individual code deletion. Preserve them during rollback and suspend issuance on older servers until any outstanding requests have been reconciled. Historical batches have no reconstructed receipts.

## CDK revocation

Review the current binding before revoking a code. A profile is disabled only if it still uses that code at execution time. For a renewed profile, review the order history manually. Revoking a code does not refund payment, reverse points or reclaim items. Check the original `balance_cdk` transaction in user management before a separately approved reversal. For `item_cdk`, reconcile the original grant and inventory ledger with support, including any opened packs. Batch results report the effect for each successful code.

## Invitation settlement failures

Invitation rewards count toward the inviter's limit on the original activation date in Asia/Shanghai. The daily statistics count invitations activated on that date that have since paid at least one recipient. The user's quota counts only grants to that inviter. Retries and replays keep the activation date and original rule snapshot, check current eligibility, and record actual grant time separately. Leave settled awards unchanged. Drain older settlement processes before switching the daily limit calculation.

In invitation statistics, open the failed and retrying records. `admin_manage` permits paged inspection and exact invitation ID lookup. The list omits user identities and raw exceptions. Missing historical reward snapshots require manual reconciliation. A retry requires a recent login, Root confirmation and a reason. Acceptance returns the invitation to pending settlement. Refresh by ID to verify the actual outcome. A settled invitation can have no grant under the existing eligibility and daily limit rules.

## Distribution campaign follow-up

Use the distribution center to page through older campaigns or filter by status and exact ID. The failure preview shows up to 50 people. The CSV reads all failed recipients of that campaign in a single database statement and records the snapshot time. Retry covers everyone still failed when the operation runs. Check the returned count and refresh to confirm delivery. A later export can differ when delivery has progressed.

## Item distribution from selected users

Revocation follows the original grant through subsequent refunds, including repeated reservations and releases. A single grant with an outstanding reservation must be retried later. Campaigns skip these recipients and check them again automatically. One ledger entry per recipient records the total and contributing grant IDs. Completed consumption, opened packs, active entitlements and unrelated grants remain unchanged. Completed campaigns are not rerun. If an earlier withdrawal missed a refund, an administrator can explicitly withdraw the remaining balance using the original grant ID. The new receipt preserves the earlier withdrawal record.

Limited profile vouchers require a future expiry. Set 1–3650 days for direct grants, campaigns, gift contents, tasks, invitations and QQ group rewards. Explicit calendar deadlines on voucher codes remain valid. For older vouchers without an expiry, verify the original grant and arrange manual replacement. No permanent permission is inferred.

Administrators with `admin_manage` can select users on the current users page and open 向所选用户发道具. The distribution center carries one recipient into the single-user form or multiple recipients into the specified-users campaign form and focuses the corresponding recipient field. The temporary list is scoped to the current administrator, consumed on arrival and kept out of the URL. Selecting recipients performs no grant; item, quantity, validity, reason and final recipient confirmation remain required.

## Public content publication and recovery

An empty database starts at revision zero with built-in content. An existing incompatible document returns HTTP 503 to both the public and admin readers. The purchase page offers a retry and hides links. Ordinary publication also checks the stored document under lock and cannot replace unreadable content, even with a matching revision. Use a compatible release to inspect it before making changes.

Each successful publication records the previous and new documents and revisions in the append-only `public_content.publish` audit entry in the same transaction. To restore an earlier publication, an operator with `sensitive_data_view` reviews the selected snapshot in the global audit. A publisher with `admin_manage` checks the current version and submits the reviewed draft fields (`cdk_purchase`, `faq`, `qq_group`, `pricing`, `thanks`) to `PUT /api/admin/public-content` with the current `expected_revision`. Verify the links and discounts before submission. The restored content gets a new revision and audit entry. A concurrent publication returns 409 and requires a fresh review. History starts with the first audited publication.

## AI prompt publication and trials

AI 服务 → 提示词调试 uses `admin_manage` to edit and publish four task prompts.
Publication requires a reason and the current AI settings revision; the prompt
and `ai.prompt.publish` audit commit in one transaction without changing model
credentials, prices, switches or audiences. Prompt and connection edits share a
revision, so stale drafts must reload before saving.

Trials also require the normal website session in the same browser. Only that
account's authorized profiles and reports can be used, with current feature
access, credit charges and spending limits. Every explicit rerun has a fresh
request ID; resending that ID replays its existing state. Trial output stays
separate from saved user explanations. Details and data retention are in
[AI prompt debugging](ai-schedule-explanation.md#提示词调试与发布).

## Optimization dead letters

Use oldest-first order or search by exact letter or original job ID to investigate a backlog. The list uses a creation time and ID cursor, including when the previous page’s last item was resolved. Refresh from the first page for new arrivals. Discarding all still affects every pending record at execution, including records outside the filter.

An operator with `optimization_manage` and a recent login can request one complimentary replay of a pending job. The server checks the original payload, current profile authorization, other work on the profile and queue capacity. A successful request returns the new job ID for follow-up. It does not consume another quota or grant compensation. Jobs involving points or items require separate reconciliation. Check the original transaction or voucher expiry before asking the user to resubmit. A conflict leaves the letter pending unless another operator already handled it.

## Optimization submission rate exemption

The `security_admin` role includes `optimization_rate_limit_bypass`. Log in to
both the normal account and management console in the same browser to apply it
automatically when submitting an optimization job. Existing administrators must
log in again after this change so the session Cookie covers `/api`.

The server validates the current administrator session and capability for each
new submission. This exempts the profile's rolling submission limit (12 per hour
for ordinary profiles, two per six hours for free previews) and the commercial
account's 30-per-hour limit. Queue capacity, account/profile authorization,
billing, runtime limits, and all other admission checks still apply. Every
accepted submission remains recorded. Expired sessions, disabled administrators,
and roles without the capability receive normal submission limits. Request-body
flags cannot grant the exemption. No item is required or consumed.

Login and logout clear the previous `/api/admin` Cookie as well as managing the
new `/api` Cookie. Capability decisions use the existing administrator operation
audit.

## Service machines

`GET /api/admin/service-machines` requires `optimization_view`. Changes require
`admin_manage` and a recent login. Deploy the database migration before updating
the API and reload open consoles before editing. Older forms lack the required
version fields and must be reloaded.

Each new connector uses a UUID `operation_id`. Retry an unchanged draft with
the same ID after a lost response. The receipt survives deletion. Editing,
toggling and deleting require the `expected_revision` from the selected row.
Heartbeats leave it unchanged. A stale request returns 409 and keeps the draft.
Compare it with the refreshed list before reopening the editor. Disable a
connector before deleting it. The configuration and audit snapshots commit
together. Snapshots omit tokens, so recovery requires the original token from
the deployment's secret store. A saved configuration still needs a successful
connection check before the machine is shown as available.

## Global operation audit

`/admin/audit` provides a read-only search across administrator operations,
items, risk reviews and access decisions, risk settings, registration invitations,
commercial limits, and administrator balance adjustments. Both the page and
`GET /api/admin/operation-audit` require `sensitive_data_view`.

Filters match the complete administrator username, action, target type/ID or
request ID. Start/end timestamps are inclusive; the form uses the device's local
time zone and sends ISO timestamps. Results use server pagination and descending
operation time, with source and ID as tie breakers. Details load on demand and
show the reason, field differences, full change data and available metadata.
Records are identified by both source and ID. Related records share the same
target type/ID or a nonempty request ID and have independent pagination.

The query preserves each source's existing retention and stored evidence. Risk
reviews expose their original case snapshot, actions and integrity hashes;
missing before/after snapshots remain marked as unavailable. Balance differences
are reconstructed exactly in PostgreSQL from the signed transaction amount and
balance after the transaction. Ordinary billing events are excluded. Sources
without an action column use `risk.settings.update` or
`commercial.limits.update`; risk review outcomes use `risk.review.`, registration
actions use `registration_invitation.`, and balance kinds use `balance.`.

### Behavior review retention

Each event expires at its original deadline or 90 days after it occurred, whichever comes first. A case combines multiple events. Its member summaries, review notes, actions and snapshot share the earliest deadline in that set. Reassessment may shorten this deadline. A manual decision, automatic archive, account deletion or restore cannot extend it. Expiration removes access and blocks review, leaving any account restriction unchanged.

API maintenance clears expired rows in batches of up to 500 per table even when evaluation is unavailable. Check `risk-retention` logs for completion times, failures and continuing backlog. After erasure the audit row retains its position, outcome, timestamps and hashes. It no longer contains account IDs, reviewer names, actions, notes or snapshots. Previous and next links can still be checked. The erased payload cannot be reconstructed or independently rehashed.

The migration adds nullable evidence deadlines without guessing dates for existing cases or audit snapshots. Unverified records are hidden from the review list, actions, counts and global audit. Before enabling access after an upgrade or restore, stop older readers and writers. Inventory legacy records separately, verify available original deadlines and chain links, and obtain approval before any irreversible cleanup. Isolate records without reliable provenance. Never use a review, migration or restore time as the start date. Validate counts, expired rows and chain continuity in isolation before reopening access.

## Timestamp ownership

The profile record and its workspace have separate timestamps:

- `user_game_accounts.updated_at` identifies the version of the account profile
  being edited.
- `user_profile_workspaces.updated_at` identifies the version of workspace
  content.

`toPublicProfile()` may expose the workspace timestamp as `updated_at` for the
normal user-facing profile payload. The admin profile summary must override that
field with the profile record timestamp before it is used by any admin mutation.
Otherwise every profile with a workspace can be rejected as stale even when no
administrator changed the profile.

When changing this flow, keep the timestamps distinct and add a regression test
where the profile and workspace timestamps differ. The test should load the
admin detail, use the returned profile timestamp in a mutation request, and
assert that the request is accepted.

## Conflict behavior

A concurrent profile or workspace change must return `409` with a message
asking the administrator to refresh and retry. Keep the handler pre-check and
the transactional row-lock check; stale data must be rejected.
