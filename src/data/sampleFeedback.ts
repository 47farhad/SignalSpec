/** First 10 messages of the Dub demo feedback; the landing "Try with sample feedback" prefill. */
export const SAMPLE_FEEDBACK = `[Source: Enterprise Churn Email | Author: derek.shaw@meridiancloud.io | Segment: enterprise]
Hi team,
Our security team paused the org-wide Dub rollout this week after an audit of workspace onboarding. Right now any workspace invite link or verified domain user lands straight into member permissions without an admin approval gate or role-scoped policy, and we cannot disable invite-link creation for non-owners. If we do not have admin-gated domain join and RBAC invite controls on the roadmap before renewal, we will have to migrate back to Bitly Enterprise.
Thanks, Derek

[Source: Intercom #4812 | Author: nina@growthloop.co | Segment: default]
Onboarding a 40-person marketing agency one email at a time is painful because invites expire after 24 hours. We just want a reusable 7-day workspace invite link that we can drop into our client Slack channel without having to re-send individual invitations every morning.

[Source: Enterprise Slack Connect | Author: priya.nair@vanguardfin.com | Segment: enterprise]
Following up on our Q2 renewal review: compliance requires that every user joining via our @vanguardfin.com domain stays in a pending approval queue until a Workspace Owner assigns a read-only or link-creator role. Self-serve instant workspace joining is a non-starter for our SOC2 auditors.

[Source: GitHub Issue #1942 | Author: marcus.bell@finledger.io | Segment: enterprise]
As an enterprise workspace admin, I need domain-matched team members to require explicit admin sign-off before accessing workspace links and billing settings. We are blocked from provisioning 120 analysts until RBAC role scoping exists on workspace invites.

[Source: Discord #feature-requests | Author: alex.rivera@launchstack.dev | Segment: default]
Would love a Slack-style shareable invite URL with a copy button inside the Invite Teammates modal so teammates on our startup plan can join with one click instead of waiting on email delivery.

[Source: Enterprise Slack Connect | Author: derek.shaw@meridiancloud.io | Segment: enterprise]
Update from our SecOps call today: we also caught that non-owner members can still invite external contractors via the API route when the UI hides the button, which is a hard blocker for our production workspace.

[Source: Enterprise Churn Email | Author: hannah.park@northstarbio.com | Segment: enterprise]
We ran into a critical onboarding failure where an invited contractor got stuck in a 403 loop after accepting an invite before SSO enforcement kicked in, and support confirmed there is no RBAC policy check on invite acceptance. Our VP of IT is threatening to cancel our annual contract over this.

[Source: GitHub Issue #2014 | Author: samir.patel@kinetichq.com | Segment: default]
When importing 350 campaign links via the Bulk Link Import CSV modal, any destination URL carrying utm_source, utm_medium, and utm_campaign silently drops everything after the second ampersand during CSV parsing. This broke our paid attribution across three product launches.

[Source: Enterprise Intercom #4905 | Author: claudia.weber@scalecommerce.de | Segment: enterprise]
Uploading a 1,200-row CSV of seasonal promo links consistently hits a 504 gateway timeout in the bulk import modal and leaves half the batch created without telling us which rows failed or succeeded. We cannot run our Black Friday link prep until bulk CSV imports stop timing out and truncating query strings.

[Source: Discord #help | Author: devon.brooks@indiecraft.co | Segment: default]
The bulk CSV importer keeps stripping my utm_content and utm_term query parameters whenever a destination URL already has a query string like ?ref=partner. I have to edit 80 links manually after every import.`;

export const SAMPLE_REPO_URL = 'https://github.com/dubinc/dub';
