# LINKUP Platform-Wide Consistency Audit

**Audit baseline:** 2026-12-27  
**Repository baseline:** `main` at `b5e3f0aabab788503a91cbda2676765696c8a49c`  
**Status:** Initial source audit documented; full workflow/runtime audit and remediation remain in progress.

## Purpose

LINKUP should behave as one coherent collaboration platform, not a set of pages that happen to share a domain. This audit traces shared user-facing concepts across the public site, authenticated workspace, messaging, collaboration, communities, profile surfaces, API contracts, and persistence.

This document separates confirmed source-level inconsistencies from items that still require runtime or product validation. A successful build or deployment is not proof that a cross-page workflow is correct.

## Audit scope and method

- Inspect every page and its loaded CSS/JavaScript dependencies.
- Trace common data (member identity, profile photo, connection state, project state, notifications, permissions) from database/API through every UI consumer.
- Compare navigation, terminology, empty/loading/error states, responsive behavior, and control semantics.
- Review API and database contracts for consistent visibility and authorization.
- Check automated tests for the exact behavior being relied upon.
- Validate real workflows with at least two accounts and mobile/desktop viewports before declaring runtime behavior verified.

## Confirmed source-level findings

| ID | Area | Finding | Evidence | Severity | Status |
|---|---|---|---|---|---|
| UI-001 | Member identity / avatars | Avatar rendering is fragmented. A shared `assets/js/avatar.js` helper exists, but several surfaces bypass it and render initials independently. | `assets/js/messages.js` renders initials in conversation rows and active-member chips; `workspace-client.js` renders initials in discoverable member cards and community member entries; `profile.html` renders initials in its public profile hero. | High | Confirmed |
| UI-002 | Profile photo propagation | Uploaded profile photos are not propagated to all profile surfaces. The authenticated profile editor and notification rendering use `profile_photo_url`, while the public profile page does not render that field. | `workspace-client.js` uses `LINKUP_AVATAR.setImage` for the current profile and notifications; `profile.html` builds the profile avatar from initials only. | High | Confirmed |
| API-001 | Chat identity contract | Messaging API responses do not include profile-photo metadata for conversation participants or message senders, so the chat UI cannot consistently render the uploaded photo from its current data contract. | `backend/src/messages.js` conversation query selects user ID, username, display name, headline and presence; message query selects sender name but not photo metadata. | High | Confirmed |
| UI-003 | Chat avatar implementation | Chat uses a separate initials-only implementation instead of the shared avatar helper and fallback behavior. | `assets/js/messages.js` defines its own `initials()` and inserts text into `.conversation-avatar` and `.active-member-avatar`. | High | Confirmed |
| UI-004 | Collaboration identity | Member discovery cards and community member entries use initials-only avatar markup despite the shared helper and profile-photo feature being available elsewhere. | `assets/js/workspace-client.js` member-card and community-member-entry renderers. | High | Confirmed |
| UX-001 | Messaging feature disclosure | The Chats interface exposes a Groups filter, but selecting it returns a message that group conversations are not available and only direct messages are supported. The label creates an expectation for a capability that is not implemented. | `assets/js/messages.js` `state.filter === "groups"` branch. | Medium | Confirmed |
| ARCH-001 | Frontend boundaries | The authenticated workspace is concentrated in a large HTML document and a large client script, while messaging has a separate large client script. Shared behavior can drift between these files. | `workspace.html` (~78 KB), `assets/js/workspace-client.js` (~103 KB), `assets/js/messages.js` (~61 KB). | Medium | Confirmed structural risk |
| QA-001 | Regression coverage | The repository contains backend tests and CI syntax checks, but no browser-level frontend test suite is present in the audited tree. Cross-page rendering and navigation regressions are therefore not directly guarded by automated UI tests. | `backend/test/` and `.github/workflows/linkup-backend-ci.yml`; no frontend/browser test directory or browser test dependency in the repository tree/package manifest. | High | Confirmed |

### Related integration warning

Open PR #35 (`Fix Phase 2.4 project management audit findings`) is not safe to merge mechanically into the current `main`: its branch is **8 commits ahead and 10 commits behind** main and the comparison reports a diverged history. Re-review its changes against current main and reconcile the overlap before deciding whether any of its changes are still needed. This is a repository integration warning, not proof that the PR's feature changes are incorrect.

## Shared product and engineering standards

These standards are the target contract for all pages and services.

### 1. Identity and profile presentation

- One canonical avatar renderer/helper must be used for every member identity surface: profile, discovery, connection lists, collaboration teams, community members, notifications, chat inbox, chat header, and message identity where appropriate.
- Display the uploaded LINKUP profile photo whenever the API returns an authorized photo URL.
- If no photo exists, the URL is unavailable, or the image fails to load, show the same deterministic identicon fallback. Never use Gravatar or an unrelated external avatar provider.
- Clicking a member's avatar or name must open that member's LINKUP profile wherever the surface represents a navigable member.
- Public photo URLs must continue to obey profile discoverability/privacy rules. Do not leak a private member's image through chat or other authenticated payloads unless the product's privacy policy explicitly allows that visibility.
- Keep image alt text, lazy loading, cache behavior, and error fallback consistent.

### 2. Design system and interaction

- Keep the existing LINKUP dark visual identity; define shared tokens for colors, surfaces, borders, typography, spacing, radii, shadows, and focus states.
- Reuse shared button, input, card, badge, dialog, menu, empty-state, loading-state, and error-state patterns.
- Controls with the same meaning must use the same label, visual hierarchy, disabled behavior, confirmation behavior, and success/error feedback.
- Every interactive control must either work or be clearly identified as unavailable/coming later; do not expose a filter or action that silently leads to a dead end.
- Maintain keyboard access, visible focus, semantic labels, and mobile touch targets.

### 3. Navigation and information architecture

- Use one consistent authenticated application shell and navigation model.
- Preserve the distinction between the public marketing/discovery site and authenticated workspace, but make the transition and return paths predictable.
- Deep links must open the intended view after authentication and must not land on a different default page.
- Back navigation, selected navigation state, and page headings must agree with the actual view.

### 4. Data and API contracts

- Define one canonical member/profile shape and document nullable fields.
- Do not independently reconstruct identity fields in each endpoint when a shared projection/serializer can be used safely.
- Every API consumer must handle missing, stale, or inaccessible data without breaking the surrounding page.
- Mutations must update or invalidate every affected view; no stale notification action or duplicate action should remain after the underlying state changes.
- Use consistent pagination, sorting, timestamps, error envelopes, and cache directives.
- Keep public and authenticated response shapes intentionally distinct and privacy-reviewed.

### 5. Permissions and lifecycle

- Enforce permissions on the backend; hiding a button is not authorization.
- Apply the same ownership, co-lead, member, connection, block, discoverability, and account-status rules across all relevant routes.
- State transitions must be explicit, validated, idempotent where appropriate, and reflected in all dependent views.
- A completed action must not remain actionable as if it were pending.

### 6. Responsive and accessible behavior

- Support narrow mobile screens, tablet widths, and desktop without horizontal overflow or hidden critical controls.
- Keep scroll ownership predictable; opening a view must not cause unrelated content to jump or load unnecessarily.
- Respect reduced-motion preferences and safe-area insets.
- Provide semantic status announcements for asynchronous results.

### 7. Testing and release discipline

- Add focused regression tests for each confirmed defect.
- Add browser-level smoke tests for signup/login, profile update/photo upload, discover/connect, collaboration membership, chat send/receive, notifications, and logout.
- Test with two real accounts, including private/discoverable profile combinations and missing/broken avatar images.
- For each fix, record CI evidence separately from manual device acceptance.
- Deploy only after review and required checks; verify the deployed behavior before calling the issue resolved.

## Remediation order

1. **Identity contract:** finalize profile-photo visibility rules and a canonical member avatar component/helper; update public profile, discovery, collaboration, communities, notifications, chat list, chat header, and message sender surfaces.
2. **Workflow state consistency:** trace connection requests, notifications, project applications/membership, community membership, and chat entry points; remove stale or contradictory actions.
3. **Navigation and shell consistency:** reconcile public-to-app navigation, deep links, selected states, back behavior, and mobile scroll ownership.
4. **Interaction and design consistency:** consolidate shared tokens and repeated controls/feedback states without changing the approved dark visual identity.
5. **Regression coverage:** introduce browser-level tests and a two-account acceptance matrix, then close the remaining findings in priority order.

## Runtime validation matrix

| Workflow | Required scenarios | Evidence required |
|---|---|---|
| Profile | Upload, replace, remove, missing photo, failed image request, private/discoverable | Two-account browser/device test |
| Discovery | Member card → profile → connect → accept/decline | API + browser test |
| Collaboration | Team list, role changes, project applications, invitations, project lifecycle | Permission tests + two-account test |
| Chat | Inbox, active member, header, incoming/outgoing messages, unread state, blocked/private profiles | API contract test + two-device test |
| Notifications | Open profile, accept/decline request, action already completed elsewhere | Regression test + browser test |
| Communities | Member identity, membership roles, posts, navigation and responsive layout | Browser test |
| Navigation | Direct links, reload, back, login redirect, logout, mobile view changes | Browser smoke tests |

## Evidence limitations

This initial pass is based on the current `main` source tree and API code. It establishes source-level inconsistencies, not the full runtime behavior of the production deployment. Authenticated upload/download, privacy edge cases, real-time message behavior, and device-specific layout still require live tests with test accounts. Items not yet inspected should not be interpreted as cleared.
