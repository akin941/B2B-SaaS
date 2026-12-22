# AI Business OS — Dokümantasyon

Durum: Phase 0 (Architecture Discovery & Technical Research) çıktıları — 2026-12-22. Bütün kararlar **Proposed** durumundadır; owner kararı bekleniyor. Bu aşamada üretim kodu, scaffold veya deployment yoktur.

## Nereden başlanır

1. [Architecture Overview](architecture/ARCHITECTURE_OVERVIEW.md) — yönetici özeti ve önerilen mimari.
2. [Open Decisions](decisions/OPEN_DECISIONS.md) — owner'ın vermesi gereken kararlar, önem sırasıyla.
3. [Decision Review](architecture/DECISION_REVIEW.md) — her kararın kaynağı, gerekçesi ve önerisi (kanonik).
4. [Delivery Roadmap](roadmap/DELIVERY_ROADMAP.md) — dikey dilimlerle yol haritası.
5. [Proof of Concept Plan](research/PROOF_OF_CONCEPT_PLAN.md) — uygulamadan önce doğrulanacaklar.

## Phase 0 çıktıları

| Çıktı | Doküman |
|---|---|
| A. Executive Architecture Review | [architecture/ARCHITECTURE_OVERVIEW.md](architecture/ARCHITECTURE_OVERVIEW.md) (Bölüm A) |
| B. Decision Review Matrix | [architecture/DECISION_REVIEW.md](architecture/DECISION_REVIEW.md) |
| C. Repository Evaluation Matrix | [research/REPOSITORY_EVALUATION.md](research/REPOSITORY_EVALUATION.md) |
| D. Technology Comparison Matrix | [research/TECHNOLOGY_COMPARISON.md](research/TECHNOLOGY_COMPARISON.md) |
| E. Proposed System Architecture | [architecture/ARCHITECTURE_OVERVIEW.md](architecture/ARCHITECTURE_OVERVIEW.md) (Bölüm E), [ai/AI_ARCHITECTURE.md](ai/AI_ARCHITECTURE.md), [ai/AGENT_ARCHITECTURE.md](ai/AGENT_ARCHITECTURE.md), [ai/MEMORY_ARCHITECTURE.md](ai/MEMORY_ARCHITECTURE.md), [security/SECURITY_ARCHITECTURE.md](security/SECURITY_ARCHITECTURE.md) |
| F. Domain & Data Model | [data/DOMAIN_MODEL.md](data/DOMAIN_MODEL.md) |
| G. Proof of Concept Plan | [research/PROOF_OF_CONCEPT_PLAN.md](research/PROOF_OF_CONCEPT_PLAN.md) |
| H. Risk Register | [architecture/RISK_REGISTER.md](architecture/RISK_REGISTER.md) |
| I. Open Decisions | [decisions/OPEN_DECISIONS.md](decisions/OPEN_DECISIONS.md) |
| J. Revised Delivery Roadmap | [roadmap/DELIVERY_ROADMAP.md](roadmap/DELIVERY_ROADMAP.md) |
| Ürün | [product/PRODUCT_VISION.md](product/PRODUCT_VISION.md), [product/PRD.md](product/PRD.md) (taslak) |

## Araştırma notları (ham kaynak)

`research/notes/` altındaki notlar 2026-12-22'de birincil kaynaklardan derlenmiştir. Her iddia kaynak bağlantısı ve `[VERIFIED]` / `[UNVERIFIED]` etiketi taşır. Sentez dokümanları bu notlara dayanır.

| Not | Konu |
|---|---|
| [01](research/notes/01-claude-agent-sdk-and-terms.md) | Claude Agent SDK, Managed Agents, Messages API, Anthropic ticari koşulları, belge yetenekleri |
| [02](research/notes/02-agent-frameworks-and-model-gateway.md) | Agent framework'leri, model gateway, sağlayıcı capability matrix, AI-UI protokolleri |
| [03](research/notes/03-memory-and-retrieval.md) | Hafıza ve retrieval |
| [04](research/notes/04-durable-execution-and-jobs.md) | Durable execution ve iş kuyrukları |
| [05](research/notes/05-authz-tenancy-supabase.md) | Yetkilendirme, tenancy, Supabase |
| [06](research/notes/06-stack-backend-frontend.md) | Stack sürümleri, backend ve frontend karşılaştırmaları |
| [07](research/notes/07-observability-evals-document-parsing.md) | Gözlemlenebilirlik, eval, belge ayrıştırma ve benchmark |
| [08](research/notes/08-erp-metadata-references.md) | ERP ve metadata mimari referansları |
| [09](research/notes/09-integration-hub-and-marketing-repos.md) | Integration Hub ve pazarlama/destek repoları |
| [10](research/notes/10-platform-api-access-constraints.md) | Platform API erişim koşulları, e-belge, KVKK notları |
| [11](research/notes/11-dev-tooling-and-skills.md) | Geliştirme araçları ve skill repoları |
| [12](research/notes/12-dgs-readonly-review.md) | Mevcut iç sistemin salt-okunur incelemesi: dersler |

## Karar durumları

`Proposed` → owner kararıyla `Accepted` / `Rejected` / `Deferred`; PoC sonucuyla `Validated`; yerini başka karar alırsa `Superseded`. Kabul edilen kararlar `decisions/adr/` altında kısa ADR'lere dönüşür.

## Sınırlar

- Lisans, KVKK ve sağlayıcı koşullarına ilişkin değerlendirmeler hukuki görüş değildir.
- Performans, doğruluk ve maliyet iddiaları ölçüme dayanmaz; PoC'lerle ölçülecektir.
- Sürüm, fiyat ve politika bilgileri 2026-12-22 tarihlidir; proje başlangıcında yeniden doğrulanmalıdır.
