# AI Business OS — Dokümantasyon

Durum: Phase 0 (Architecture Discovery & Technical Research) çıktıları — 2026-12-22; aynı gün owner geri bildirimiyle revize edildi (bkz. "Revizyon"). Bütün kararlar **Proposed** durumundadır; owner kararı bekleniyor. Bu aşamada üretim kodu, scaffold veya deployment yoktur.

## Nereden başlanır

1. [Architecture Overview](architecture/ARCHITECTURE_OVERVIEW.md) — yönetici özeti ve önerilen mimari.
2. [Open Decisions](decisions/OPEN_DECISIONS.md) — owner'ın vermesi gereken kararlar, önem sırasıyla.
3. [Decision Review](architecture/DECISION_REVIEW.md) — her kararın kaynağı, gerekçesi ve önerisi (kanonik).
4. [Delivery Roadmap](roadmap/DELIVERY_ROADMAP.md) — dikey dilimlerle yol haritası.
5. [Proof of Concept Plan](research/PROOF_OF_CONCEPT_PLAN.md) — neyin, ne zaman doğrulanacağı ve hangisinin gerçekten bloke ettiği.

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
| Runtime sınırları | [ai/RUNTIME_BOUNDARIES.md](ai/RUNTIME_BOUNDARIES.md) |
| Build vs adopt | [architecture/BUILD_VS_ADOPT.md](architecture/BUILD_VS_ADOPT.md) |
| Dağıtım planı | [architecture/DEPLOYMENT_PLAN.md](architecture/DEPLOYMENT_PLAN.md) |
| Geliştirme işleyişi (CI, tren, swarm) | [process/DEVELOPMENT_WORKFLOW.md](process/DEVELOPMENT_WORKFLOW.md) |
| **Nerede kaldık, sıradakiler, owner kararları** | [roadmap/HANDOVER.md](roadmap/HANDOVER.md) |
| Ajanlara verilen metinler | [process/agents/](process/agents/README.md) |
| PoC-1 eşikleri (owner onayı bekliyor) | [research/POC1_THRESHOLDS.md](research/POC1_THRESHOLDS.md) |
| Runtime PoC'si API bütçesi | [research/RUNTIME_POC_BUDGET.md](research/RUNTIME_POC_BUDGET.md) |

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
| 12 | Mevcut iç sistemin salt-okunur incelemesi. Depo herkese açık olduğu için owner kararıyla depoda tutulmaz; dersleri karar matrisine ve risk kaydına işlenmiştir |
| [13](research/notes/13-deployment-hetzner-cloudflare-aws.md) | Hetzner, Docker Compose, Cloudflare ve AWS taşınabilirliği |
| [14](research/notes/14-ci-velocity-and-agent-swarm.md) | CI hızı, merge train ve agent swarm |
| [15](research/notes/15-build-vs-adopt.md) | Kendi yazılacak bileşenler için build-vs-adopt incelemesi |
| [16](research/notes/16-agent-sdk-openrouter-reassessment.md) | Claude Agent SDK × OpenRouter yeniden değerlendirmesi (01 ve 02'yi düzeltir) |

## Revizyon (owner geri bildirimi, 2026-12-22)

Owner, 70 kararın toplu onayını vermedi ve sekiz konunun yeniden değerlendirilmesini istedi. Yapılan değişiklikler:

1. **Agent SDK ve Claude dışı modeller:** tespit düzeltildi; runtime bağımlılığı, model bağımlılığı, resmî destek, teknik uyumluluk ve ticari koşullar ayrıldı ([not 16](research/notes/16-agent-sdk-openrouter-reassessment.md)).
2. **OpenRouter koşulları:** API erişiminin yeniden satışı (§7) ile ürüne AI özelliği gömme (§5.1) ayrıldı; OpenRouter aday platform sağlayıcısı oldu (D-043).
3. **Runtime PoC'si:** dört adayla yeniden tasarlandı; ön seçim kaldırıldı (D-040, PoC-1).
4. **Sorumluluk sınırları:** AI Core, AgentRuntime, ModelPort ve Model Gateway ayrıldı ([RUNTIME_BOUNDARIES](ai/RUNTIME_BOUNDARIES.md)).
5. **Kendi yazılacak bileşenler:** çoğu benimsenen kütüphanelere indirildi ([BUILD_VS_ADOPT](architecture/BUILD_VS_ADOPT.md), D-106).
6. **PoC önceliği:** M1'in başlamasını bloke eden PoC kalmadı; yalnız AI kısmı runtime PoC'sini bekler.
7. **Dağıtım:** Hetzner Cloud, Docker Compose ve Cloudflare planı yazıldı ([DEPLOYMENT_PLAN](architecture/DEPLOYMENT_PLAN.md), D-034).
8. **Açık kararlar:** tek tabloda toplandı; iki yeni karar eklendi (O-17, O-18).
9. **Geliştirme işleyişi:** hedefli CI, merge train ve agent swarm değerlendirildi ([DEVELOPMENT_WORKFLOW](process/DEVELOPMENT_WORKFLOW.md), D-104, D-105).

## Owner kararları (2026-12-22)

Kabul edilen kararların tam listesi [DECISION_REVIEW](architecture/DECISION_REVIEW.md) başındadır; her biri için kısa bir ADR vardır: [decisions/adr](decisions/adr/README.md). Özet:

- **Kapsam (D-107, D-110):** ürün mevcut iç sistemin yeniden tasarımı değildir. Ortak çekirdek sektörden bağımsızdır: organizasyon, yetkilendirme, CRM, iş yönetimi, belge yönetimi, AI, konfigürasyon, audit. İlk Industry Pack profesyonel hizmet şirketleri içindir; sektör dili pack'te etiket olarak yaşar.
- **Ekip (D-108):** tek insan geliştirici ve ürün sahibi, Claude Code ajanları, ChatGPT bağımsız inceleme; takvim ölçülen hızdan üretilir.
- **Teknoloji:** dört adaylı runtime PoC'si (D-040), düz PostgreSQL (D-025), Fastify + Zod (D-021), Vite SPA + React (D-023), OpenRouter birincil aday (D-043), Hetzner Cloud + Docker Compose (D-034), pilotta güvenli kip (D-109).
- **V1 dışında (D-085, D-110):** zaman kaydı, hizmet faturası, e-belge entegrasyonu, veri taşıma.

[PRD](product/PRD.md) ve [domain modeli](data/DOMAIN_MODEL.md) owner'ın keşif cevaplarıyla kesinleşti.

**Bütçe (D-111):** yatırıma kadar ürün API harcaması ayda en fazla $150; runtime PoC'si küçültüldü ve OpenRouter kolları ertelendi: iki Anthropic kolu, beklenen yaklaşık $20 ([RUNTIME_POC_BUDGET](research/RUNTIME_POC_BUDGET.md)).

## Karar durumları

`Proposed` → owner kararıyla `Accepted` / `Rejected` / `Deferred`; PoC sonucuyla `Validated`; yerini başka karar alırsa `Superseded`. Kabul edilen kararlar `decisions/adr/` altında kısa ADR'lere dönüşür.

## Sınırlar

- Lisans, KVKK ve sağlayıcı koşullarına ilişkin değerlendirmeler hukuki görüş değildir.
- Performans, doğruluk ve maliyet iddiaları ölçüme dayanmaz; PoC'lerle ölçülecektir.
- Sürüm, fiyat ve politika bilgileri 2026-12-22 tarihlidir; proje başlangıcında yeniden doğrulanmalıdır.
