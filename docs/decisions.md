# Why ZeroClaw

The historical commit [7e73bda](https://github.com/abdulhaseeb7603/company-agents/commit/7e73bda) changed the generated deployment to OpenClaw. The old README and checked-in Compose example continued to reference ZeroClaw. This branch uses a single runtime family for both local workers and the optional organization.

| Option | Strength for this project | Decision |
| --- | --- | --- |
| [ZeroClaw](https://github.com/zeroclaw-labs/zeroclaw) | Rust executable, provider profiles, local models and tools. Workers can run once per job. | Pinned 0.9.1. Restricted analysis workers leave all external actions to the typed sales engine. |
| [OpenClaw](https://github.com/openclaw/openclaw) | Gateway, channels, sessions and interactive assistant capabilities | A persistent gateway and WebSocket adapter would add an integration boundary. |
| [Hermes Agent](https://github.com/NousResearch/hermes-agent) | Reusable skills, conversation search and adaptive personal assistance | The first release prioritizes auditable sales transitions over autonomous skill changes. |

This is an architectural choice. No controlled hardware benchmark or universal feature ranking was performed. The container stack remains considerably larger than the standalone Rust route. Optional [Paperclip process adapters](https://docs.paperclip.ing/reference/adapters/process/) let Paperclip create a fresh worker and receive updated issues through its API. [Local Ollama](https://docs.ollama.com/api/chat) supports the no-paid-model-key route.

## Evidence behind the workflow

- [Nat Eliason's management demonstration](https://mixergy.com/interviews/how-nat-eliasons-openclaw-earned-177417/) informed the single-manager reporting structure. Specialist outputs should reach the founder as decisions.
- [SaaStr's sponsorship account](https://www.saastr.com/we-built-our-own-outbound-tool-in-a-weekend-our-agents-picked-a-vendor-wed-never-heard-of-and-they-closed-a-sponsorship-on-their-own-the-agents-019/) illustrates one observable buying signal, an extended buyer conversation, human review and a contract. This system records an agreement and a cleared payment as different events.
- [Andon Labs](https://andonlabs.com/evals/mmm-bench) demonstrates how sales can coexist with losses. Record acquisition, delivery, model and founder costs before expanding.
- [FTC commercial email guidance](https://www.ftc.gov/business-guidance/resources/can-spam-act-compliance-guide-business) informs the commercial footer and stop handling. Each operator must review sending rules for the recipient's jurisdiction and provider. The tool does not determine the lawful basis.
- [Stripe availability](https://stripe.com/global) and [session retrieval](https://docs.stripe.com/api/checkout/sessions/retrieve) inform the separate manual and provider-verified routes. A redirect or a claim in an email cannot unlock the provider payment gate.
