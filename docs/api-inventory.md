# HTTP operation inventory

Full source snapshot: API 3.0.0, exactly 150 server operations, pinned to backend commit `3d0ea93c37c311d37311a352781117978d7c27b7`. The original project-key surface remains 93 operations, of which 90 are callable and three human-only API-key compatibility stubs reject before HTTP. `HumanSessionClient` has 100 typed methods (98 wire-callable plus two local paid-image refusals); `PublicCallbackClient` has nine; `InternalServiceClient` has two; `BillingServiceClient` has four. The union is exactly 150. The project-key table below remains the reviewed compatibility inventory; the additional operations are listed separately. Shared 49 dual-auth operations use human session mode as well, except `createImageGeneration` and `uploadImage` which require the project key in the actual paid routes. Paths are relative to `/api/v1` except the explicit origin-level public endpoints and private root billing endpoints. ATP v3, completion and authenticated source/wiki project routes retain negotiation. Explicit legacy methods require read-only contract 2.

| Operation ID / client method | HTTP | Path | Bearer |
| --- | --- | --- | --- |
| deliverWorkflowResult | POST | `/atp/v3/chats/{chat_id}/deliveries` | Yes |
| delegateToTeam | POST | `/atp/v3/chats/{chat_id}/delegations` | Yes |
| getDetachedTask | GET | `/atp/v3/chats/{chat_id}/tasks/{task_id}` | Yes |
| cancelDetachedTask | POST | `/atp/v3/chats/{chat_id}/tasks/{task_id}/cancel` | Yes |
| classifyPhase | POST | `/atp/v3/chats/{chat_id}/classify-phase` | Yes |
| classifyChoice | POST | `/atp/v3/chats/{chat_id}/classify-choice` | Yes |
| startIndependentJob | POST | `/atp/v3/chats/{chat_id}/jobs` | Yes |
| sendChatMessage | POST | `/atp/v3/chats/{chat_id}/messages` | Yes |
| recoverChatDictionary | GET | `/atp/v3/chats/{chat_id}/dictionary` | Yes (contract 3 and `pii_anonymization`) |
| streamChatEvents | GET | `/atp/v3/chats/{chat_id}/events` | Yes |
| cancelChatTurn | POST | `/atp/v3/chats/{chat_id}/cancel` | Yes |
| steerChatTurn | POST | `/atp/v3/chats/{chat_id}/steer` | Yes |
| resolveChatTool | POST | `/atp/v3/chats/{chat_id}/tool-output` | Yes |
| resolveChatApproval | POST | `/atp/v3/chats/{chat_id}/approval` | Yes |
| forkChat | POST | `/atp/v3/chats/{chat_id}/fork` | Yes |
| restoreChat | POST | `/atp/v3/chats/{chat_id}/restore` | Yes |
| getCapabilities | GET | `/atp/v3/capabilities` | Yes |
| healthCheck | GET | `/up` | No |
| getJwks | GET | `/.well-known/jwks.json` | No |
| createWorkspace | POST | `/workspaces` | Yes |
| listWorkspaces | GET | `/workspaces` | Yes |
| getWorkspace | GET | `/workspaces/{workspace_id}` | Yes |
| updateWorkspace | PUT | `/workspaces/{workspace_id}` | Yes |
| createProjectTool | POST | `/tools` | Yes |
| listProjectTools | GET | `/tools` | Yes |
| getProjectTool | GET | `/tools/{name}` | Yes |
| updateProjectTool | PUT | `/tools/{name}` | Yes |
| deleteProjectTool | DELETE | `/tools/{name}` | Yes |
| createChat | POST | `/workspaces/{workspace_id}/chats` | Yes |
| listChats | GET | `/workspaces/{workspace_id}/chats` | Yes |
| getChat | GET | `/workspaces/{workspace_id}/chats/{chat_id}` | Yes |
| listCompletions | GET | `/workspaces/{workspace_id}/chats/{chat_id}/completions` | Yes |
| getCompletion | GET | `/workspaces/{workspace_id}/chats/{chat_id}/completions/{completion_id}` | Yes |
| indexWorkspaceFiles | GET | `/workspaces/{workspace_id}/files` | Yes |
| createWorkspaceFile | POST | `/workspaces/{workspace_id}/files` | Yes |
| updateWorkspaceFile | PUT | `/workspaces/{workspace_id}/files` | Yes |
| deleteWorkspaceFile | DELETE | `/workspaces/{workspace_id}/files` | Yes |
| downloadWorkspaceFile | GET | `/workspaces/{workspace_id}/files/download` | Yes |
| convertWorkspaceFileToPdf | POST | `/workspaces/{workspace_id}/files/convert-to-pdf` | Yes |
| createAgent | POST | `/agents` | Yes |
| listAgents | GET | `/agents` | Yes |
| getAgent | GET | `/agents/{agent_id}` | Yes |
| updateAgent | PUT | `/agents/{agent_id}` | Yes |
| deleteAgent | DELETE | `/agents/{agent_id}` | Yes |
| createTeam | POST | `/teams` | Yes |
| listTeams | GET | `/teams` | Yes |
| getTeam | GET | `/teams/{team_id}` | Yes |
| updateTeam | PUT | `/teams/{team_id}` | Yes |
| deleteTeam | DELETE | `/teams/{team_id}` | Yes |
| listModels | GET | `/models` | Yes |
| createApiKey | POST | `/api-keys` | Unsupported: human session + CSRF |
| listApiKeys | GET | `/api-keys` | Unsupported: human session + CSRF |
| deleteApiKey | DELETE | `/api-keys/{key_id}` | Unsupported: human session + CSRF |
| testGenerateImage | POST | `/tests/images/generate` | No |
| createImageGeneration | POST | `/images/generations` | Yes |
| getImageGeneration | GET | `/images/generations/{record}` | Yes |
| uploadImage | POST | `/images/uploads` | Yes |
| listImageModels | GET | `/images/models` | Yes |
| downloadArtifact | GET | `/artifacts/download` | No |
| handleProviderWebhook | POST | `/webhooks/providers/{provider}` | No |
| uploadChatAttachment | POST | `/workspaces/{workspace_id}/chats/{chat_id}/attachments` | Yes |
| listChatAttachments | GET | `/workspaces/{workspace_id}/chats/{chat_id}/attachments` | Yes |
| getChatAttachment | GET | `/workspaces/{workspace_id}/chats/{chat_id}/attachments/{attachment_id}` | Yes |
| deleteChatAttachment | DELETE | `/workspaces/{workspace_id}/chats/{chat_id}/attachments/{attachment_id}` | Yes |
| retryChatAttachment | POST | `/workspaces/{workspace_id}/chats/{chat_id}/attachments/{attachment_id}/retry` | Yes |
| downloadChatAttachment | GET | `/workspaces/{workspace_id}/chats/{chat_id}/attachments/{attachment_id}/download` | Yes |
| uploadWikiSource | POST | `/workspaces/{workspace_id}/files/sources` | Yes |
| getWikiSource | GET | `/workspaces/{workspace_id}/files/sources/{file_id}` | Yes |
| downloadWikiSource | GET | `/workspaces/{workspace_id}/files/sources/{file_id}/download` | Yes |
| withdrawWikiSource | POST | `/workspaces/{workspace_id}/wiki/outbox/files` | Yes |
| createWikiInboxRun | POST | `/workspaces/{workspace_id}/wiki/inbox/runs` | Yes |
| createWikiOutboxRun | POST | `/workspaces/{workspace_id}/wiki/outbox/runs` | Yes |
| createWikiSyncRun | POST | `/workspaces/{workspace_id}/wiki/syncs` | Yes |
| getWikiOperation | GET | `/workspaces/{workspace_id}/wiki/operations/{operation_id}` | Yes |
| listWikiCategories | GET | `/workspaces/{workspace_id}/wiki/categories` | Yes |
| getWikiCategoryIndex | GET | `/workspaces/{workspace_id}/wiki/categories/{category_id}/index` | Yes |
| getWikiWebhookJwks | GET | `/.well-known/wiki-webhook-jwks.json` | No |
| streamChatEventsLegacy | GET | `/chats/{chat_id}/events` | Yes |
| getCapabilitiesLegacy | GET | `/capabilities` | Yes |
| deleteWorkspace | DELETE | `/workspaces/{workspace_id}` | Yes |
| updateChat | PUT | `/workspaces/{workspace_id}/chats/{chat_id}` | Yes |
| deleteChat | DELETE | `/workspaces/{workspace_id}/chats/{chat_id}` | Yes |
| listChatCrons | GET | `/workspaces/{workspace_id}/crons` | Yes |
| getChatCron | GET | `/workspaces/{workspace_id}/crons/{cron_id}` | Yes |
| updateChatCron | PATCH | `/workspaces/{workspace_id}/crons/{cron_id}` | Yes |
| deleteChatCron | DELETE | `/workspaces/{workspace_id}/crons/{cron_id}` | Yes |
| listProjectSkills | GET | `/projects/{project_id}/skills` | Yes |
| createProjectSkill | POST | `/projects/{project_id}/skills` | Yes |
| getProjectSkill | GET | `/projects/{project_id}/skills/{skill_id}` | Yes |
| updateProjectSkill | PUT | `/projects/{project_id}/skills/{skill_id}` | Yes |
| deleteProjectSkill | DELETE | `/projects/{project_id}/skills/{skill_id}` | Yes |
| getProjectUsage | GET | `/projects/{project_id}/usage` | Yes |
| getProjectLogs | GET | `/projects/{project_id}/logs` | Yes |

## Project resource operations

The 14 operations above add workspace and chat deletion, chat rename, four chat cron operations, five project skill operations and two project reports. Their success statuses are:

| Operation group | Success behavior |
| --- | --- |
| `deleteWorkspace`, `deleteChat` | `200` with the deletion outcome and its pending cleanup intents. Access is cut at once; this is not proof of physical purge. |
| `deleteChatCron`, `deleteProjectSkill` | `204`, returned as `undefined`. |
| `createProjectSkill` | `201` with the created skill. |
| Other operations | `200`. |

Read [API reference](api-reference.md#project-resources) for validation, report helpers, pagination and error behavior.


## Additional operation IDs

| Operation ID / method | HTTP | Path | Credential mode |
| --- | --- | --- | --- |
| acknowledgeImageGenerationNotification | POST | `/atp/v3/image-generations/notifications` | callback |
| listImageGenerations | GET | `/images/generations` | human |
| getImageGenerationHistory | GET | `/images/history/{record}` | human |
| getAuthCsrf | GET | `/auth/csrf` | human |
| registerUser | POST | `/auth/register` | human |
| registerFromInvitation | POST | `/auth/register-from-invitation` | human |
| login | POST | `/auth/login` | human |
| forgotPassword | POST | `/auth/password/forgot` | human |
| resetPassword | POST | `/auth/password/reset` | human |
| logout | DELETE | `/auth/session` | human |
| getAuthenticatedUser | GET | `/auth/me` | human |
| sendEmailVerification | POST | `/auth/email/verification-notification` | human |
| verifyEmail | GET | `/auth/email/verify/{id}/{hash}` | human |
| resolveInvitation | POST | `/invitations/resolve` | human |
| acceptInvitation | POST | `/invitations/accept` | human |
| listCompanies | GET | `/companies` | human |
| createCompany | POST | `/companies` | human |
| getCompany | GET | `/companies/{company_id}` | human |
| updateCompany | PUT | `/companies/{company_id}` | human |
| deleteCompany | DELETE | `/companies/{company_id}` | human |
| getCompanyUsage | GET | `/companies/{company_id}/usage` | human |
| listCompanyMembers | GET | `/companies/{company_id}/members` | human |
| updateCompanyMember | PUT | `/companies/{company_id}/members/{user_id}` | human |
| deleteCompanyMember | DELETE | `/companies/{company_id}/members/{user_id}` | human |
| listCompanyInvitations | GET | `/companies/{company_id}/invitations` | human |
| inviteCompanyMember | POST | `/companies/{company_id}/invitations` | human |
| deleteCompanyInvitation | DELETE | `/companies/{company_id}/invitations/{invitation_id}` | human |
| resendCompanyInvitation | POST | `/companies/{company_id}/invitations/{invitation_id}/resend` | human |
| listCompanyProjects | GET | `/companies/{company_id}/projects` | human |
| createProject | POST | `/companies/{company_id}/projects` | human |
| getCompanyBillingWallet | GET | `/companies/{company_id}/billing/wallet` | human |
| listCompanyBillingTransactions | GET | `/companies/{company_id}/billing/transactions` | human |
| quoteCompanyBillingTopup | POST | `/companies/{company_id}/billing/top-up-quotes` | human |
| createCompanyBillingTopup | POST | `/companies/{company_id}/billing/top-ups` | human |
| setupCompanyBillingPaymentMethod | POST | `/companies/{company_id}/billing/payment-methods/setup` | human |
| updateCompanyAutoRecharge | PUT | `/companies/{company_id}/billing/auto-recharge` | human |
| receiveStripeBillingWebhook | POST | `/billing/webhooks/stripe` | callback |
| getProjectSpendLimit | GET | `/projects/{project_id}/spend-limit` | human |
| updateProjectSpendLimit | PUT | `/projects/{project_id}/spend-limit` | human |
| getApiKeySpendLimit | GET | `/api-keys/{key_id}/spend-limit` | human |
| updateApiKeySpendLimit | PUT | `/api-keys/{key_id}/spend-limit` | human |
| getProject | GET | `/projects/{project_id}` | human |
| updateProject | PUT | `/projects/{project_id}` | human |
| deleteProject | DELETE | `/projects/{project_id}` | human |
| listProjectMembers | GET | `/projects/{project_id}/members` | human |
| assignProjectMember | PUT | `/projects/{project_id}/members/{user_id}` | human |
| unassignProjectMember | DELETE | `/projects/{project_id}/members/{user_id}` | human |
| listUsers | GET | `/users` | human |
| getUser | GET | `/users/{user_id}` | human |
| updateUserPlatformRole | PUT | `/users/{user_id}/platform-role` | human |
| receiveElevenLabsCallback | POST | `/wiki/providers/elevenlabs/callback` | callback |
| internalWikiDispatch | POST | `/internal/wiki/dispatch` | internal |
| internalChatAttachmentResolve | POST | `/internal/chat-attachments/resolve` | internal |
| checkAdmissionBilling | POST | `/internal/v1/billing/admissions/check` | billing |
| reserveBilling | POST | `/internal/v1/billing/reservations` | billing |
| settleBilling | POST | `/internal/v1/billing/reservations/{reservation_id}/settle` | billing |
| releaseBilling | POST | `/internal/v1/billing/reservations/{reservation_id}/release` | billing |
