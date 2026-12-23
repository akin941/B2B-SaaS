Durum: Kesinleşti (M1 için) — owner'ın domain keşfi cevaplarıyla, 2026-12-22. Değişiklikler ADR ile yapılır.

# Domain Model — AI Business OS (kavramsal)

> Bu doküman kavramsal modeldir; SQL, migration veya ORM kodu içermez. Kanonik karar kaynağı [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) dosyasıdır (D-0xx). `[Öneri]` etiketli maddeler modelleme ayrıntısıdır; uygulama sırasında ADR ile netleşir.
>
> **Kapsam (D-107, D-110, Accepted):** ürün mevcut iç sistemin yeniden tasarlanmış bir sürümü değildir. Çekirdek sektörden bağımsızdır: organizasyon, yetkilendirme, CRM, iş yönetimi, belge yönetimi, AI, konfigürasyon ve audit. İlk Industry Pack profesyonel hizmet şirketleri içindir. Kilometre taşı ve artımların (A1–A6, B1–B6, C1–C6) geçerli tanımı [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md).

Kanıt notları: [N03](../research/notes/03-memory-and-retrieval.md) · [N04](../research/notes/04-durable-execution-and-jobs.md) · [N05](../research/notes/05-authz-tenancy-supabase.md) · [N07](../research/notes/07-observability-evals-document-parsing.md) · [N08](../research/notes/08-erp-metadata-references.md) · [N09](../research/notes/09-integration-hub-and-marketing-repos.md) · [N10](../research/notes/10-platform-api-access-constraints.md) · N12, mevcut iç sistem.

## 0. Terimler

| Terim | Anlam |
|---|---|
| Tenant | Platform müşterisi olan şirket/kurum; izolasyon sınırı. Yetki kapsamındaki `organization` = tenant'ın tamamı |
| Legal entity | Tenant içindeki tüzel kişilik |
| Org node | Tek organizasyon ağacının düğümü: tüzel kişi → şube → departman → ekip (D-060) |
| Account | Firma kaydı (CRM): tenant'ın ilişkide olduğu dış firma |
| Project | İş yönetiminin temel birimi; pack etiketle yeniden adlandırabilir |
| Action / Query | Registry'de bir kez tanımlanan yazma / okuma işlemi (D-013) |
| Principal | İşlemi yapan kimlik: üye, ajan service identity, entegrasyon, sistem, destek |

Adlandırma: iş entity'leri PascalCase (`Account`, `Project`), platform kayıtları snake_case yazılmıştır; fiziksel adlandırma M1'de belirlenir.

## 0.1 Genellik kuralı (D-107, D-110)

Her yeni gereksinim üç yoldan birine yönlendirilir:

| Soru | Gittiği yer |
|---|---|
| Farklı sektörlerde kullanılabilir mi? | **Çekirdek** (nötr ad) |
| Yalnız profesyonel hizmetlere mi özgü? | **Pack** (etiket, şablon, rol, özel alan) |
| Tek bir şirkete mi özgü? | **Tenant konfigürasyonu**, o da karşılamıyorsa **kapsam dışı** |

**Çekirdeğe girmez:** mevcut iç sistemin sektörel terminolojisi, analiz araçları, denetim algoritmaları ve özel iş mantığı; ondan taşınan kod, metin, şablon veya veri. Bulgu ve risk işareti çekirdek entity'si değildir; pack konfigürasyonudur.

## 1. Bounded contexts ve context map (V1)

```mermaid
flowchart TB
  PLT["Platform: tenancy and entitlement"]
  IAM["Identity and Access"]
  ORG["Organization"]
  MOD["Module Registry and Metadata"]
  subgraph BIZ["Business modules"]
    CRM["CRM"]
    WRK["Work Management"]
    DOC["Documents"]
  end
  AI["AI"]
  GW["Model Gateway"]
  INT["Integration"]
  AUD["Audit"]
  NTF["Notifications"]

  PLT --> IAM
  PLT --> MOD
  IAM --> ORG
  MOD --> BIZ
  CRM --> WRK
  CRM --> DOC
  WRK --> DOC
  INT --> DOC
  AI -->|"yalnız action/query registry"| BIZ
  BIZ -->|"domain event"| NTF
  BIZ --> AUD
  AI --> AUD
  AI -->|"model çağrısı ve uç nokta izni"| GW
  GW -->|"usage"| PLT
```

Kurallar: modül başka modülün tablosuna ya da iç koduna erişmez; yalnız public API, action/query registry ve domain event'leri kullanır (D-010, D-011). Modüller arası ilişki deklaratif link ile ilan edilir [Öneri, N08].

| Context | Amaç | Sahip olduğu entity'ler | İlk | Upstream → Downstream |
|---|---|---|---|---|
| Platform | Tenancy, hak, işletim kipi | tenant, plan, entitlement, support_grant, break_glass_access, tenant_data_key, processed_event, operating_mode | A1 (safe mode C6; plan/billing M4) | — → tümü |
| Identity & Access | Kimlik ve yetki | app_user, membership, role, role_grant, role_assignment, service_identity, delegation, resource_share, external_access | A1–A2 (dış kullanıcı C4) | Platform → tümü |
| Organization | Tek organizasyon ağacı | org_node (legal_entity, branch, department, team), position | A1 (position M3) | IAM → yetki kapsamı |
| Module Registry & Metadata | Modül, konfigürasyon, pack, terminoloji | module_state, field_definition, view/form config, pack, config_version, apply_journal, label_set | A3 registry; B5 | Platform → iş modülleri, AI |
| CRM | Firma, ilişki, kişi | Account, RelationshipType, AccountRelationship, Contact, Activity, Tag | A3 | Organization → Work, Documents |
| Work Management | Proje ve görev | Project, ProjectTemplate, ProjectMember, Task, ChecklistTemplate, Checklist, ChecklistItem, Note | A4 (şablon ve tekrar B5) | CRM → Documents |
| Documents | Dosya, belge talebi, Document Intelligence, inceleme ve onay, rapor | DocumentType, Document, DocumentVersion, DocumentRequestList, DocumentRequest, extraction, extraction_review, Review, Report, ReportSource | B1–B4, B6 | CRM, Work, Integration → AI |
| AI | Konuşma, ajan, hafıza | conversation, agent_*, proposed_action, approval, autonomy_policy, memory_fact, embedding | A5–A6 (hafıza B6; ajan C1–C2) | Registry, IAM → Audit |
| Model Gateway | Model erişimi ve ölçüm | provider_credential, routing_policy, budget, endpoint_grant, usage_reconciliation, usage_record | A5 (BYOK M4) | AI, Documents → sağlayıcılar, Platform |
| Integration | Dış sistemler | connector, connection, credential, sync_cursor, webhook_inbox | C3 | IAM → Documents, AI |
| Audit | Değişmez iz | audit_event | A1–A6 | tümü → — |
| Notifications | Bildirim | notification, notification_preference | C1 [Öneri] | event'ler → kullanıcı |

## 2. Core entities

### 2.1 Platform, Identity & Access, Organization

| Entity | Amaç | Ana nitelikler | Invariant'lar |
|---|---|---|---|
| tenant | Müşteri | id, slug, locale, base_currency, status, data_policy | İzolasyon sınırı; silme yalnız export + purge akışıyla |
| entitlement | Lisans hakkı (D-004) | tenant_id, module_key, limits, valid_from, valid_to | Modül enable için gerekli |
| external_access | Dış kullanıcının firma bağı (C4) | membership_id, account_id, expires_at | Yalnız o firmanın belge talepleri; süreli ve geri alınabilir |
| operating_mode | Güvenli kip (D-109, C6) | mode (normal, safe), reason, triggered_by, changed_at | Güvenli kipte ajanlar durur, yazma kapanır, okuma sürer; çıkış yalnız owner işlemidir |
| usage_record | Kullanım defteri (sahibi Model Gateway) | tenant_id, actor, agent, model, tokens, cost, occurred_at | Yalnız eklemeli |
| processed_event | Tüketici tarafı yineleme koruması | tenant_id, consumer, event_id, processed_at | (tenant_id, consumer, event_id) birincil anahtar; yalnız eklenir |
| app_user | Global kimlik | id, email, display_name, status, auth_issuer + auth_subject (`auth_ref`, ADR-0014) | Tenant'a ait değil; iş verisi tutmaz. Oturum ve parola tabloları sarmalanan auth kütüphanesinindir (D-026) |
| membership | Kullanıcının tenant'taki varlığı | tenant_id, user_id, type, home_node_id, status | (tenant, user) tekil; pasifse tüm erişim kapanır |
| role_assignment | Rolün üyeye atanması | membership_id, role_id, org_node_id (ops.) | Düğüm verilirse rol yalnız o alt ağaçta geçerli |
| role / grant | İzin seti | role_id, permission_key, scope, condition | permission_key kod kataloğunda olmalı; yalnız allow |
| service_identity | Ajan/entegrasyon kimliği | tenant_id, kind, owner_membership_id, status | İnsan sorumlu zorunlu; wildcard yok |
| delegation | "Kullanıcı adına" hak | membership_id, service_identity_id, permission_subset, expires_at | Delegatörün hakkını aşamaz |
| resource_share | Tekil kayıt paylaşımı | subject, resource_type, resource_id, relation | Tekil paylaşım yalnız ilan edilen kaynak türünde |
| support_grant | Destek erişimi (D-064) | tenant_id, support_actor, reason, approved_by, expires_at | Süreli, tenant onaylı, audit'li |
| break_glass_access | Acil durum erişimi (D-064) | tenant_id, actor, reason, review | Ayrı yol; tek insanlı modelde (D-108) onay, bildirim, süre ve inceleme koşulları: [SECURITY_ARCHITECTURE §9.3](../security/SECURITY_ARCHITECTURE.md#93-destek-erişimi-d-064) |
| tenant_data_key | Tenant veri anahtarı (D-092) | tenant_id, wrapped_key, key_version, destroyed_at | Sarılı saklanır (envelope encryption); tenant silmede imha; şifre metni biçimi için hazır kütüphane sarmalanır (D-092) |
| org_node | Organizasyon ağacı düğümü | type, parent_id, name | Sıra: legal_entity → branch → department → team; döngü yok |
| legal_entity (org_node türü) | Tüzel kişilik | tax_number, country | Sözleşme tarafı olan tenant şirketi; alt ağacın köküdür |
| position | Unvan (M3) | title, org_node_id | Yetki vermez [Öneri, N12 dersi] |

### 2.2 Metadata, Documents, AI, Integration

| Entity | Amaç | Ana nitelikler | Invariant'lar |
|---|---|---|---|
| module_state | Tenant'ta modül durumu | module_key, state, version, enabled_at | §4.4 geçişleri |
| field_definition | Özel alan (D-071) | field_id, entity_key, type, validation, indexed, status, owner_pack | field_id ve type değişmez; silme yok, `archived` |
| config_version | View/form/pack sonucu | kind, version, content, author, source | Yayınlanan sürüm değişmez |
| apply_journal | Uygulama günlüğü | plan, previous_values, approved_by | Rollback'in kaynağı |
| label_set | Terminoloji katmanı (§4.5) | source (pack, tenant), locale, key, label | Yalnız görünen adı değiştirir; API, izin anahtarı ve entity adı değişmez |
| extraction | Çıkarım sonucu | method, schema_version, fields, evidence | Yeni deneme yeni kayıt |
| extraction_review | Çıkarım inceleme kuyruğu (B3) | assignee, failed_checks, decision | Şüpheli alan insan onayı olmadan kesinleşmez (N07) |
| proposed_action | Önerilen işlem (D-049) | action_key, args, args_hash, preview, status | "executed" yalnız backend yazar |
| autonomy_policy | Tenant onay politikası (D-053) | action_key, tier, amount_limit, updated_by | Yüksek riskli alanda insan onayı kapatılamaz |
| approval | İnsan onayı | proposed_action_id, approver, args_hash, expires_at | Tek kullanımlık; onaylanan hash = yürütülen hash |
| agent_definition / agent_version | Ajan konfigürasyonu (D-055) | instructions, allowed_actions, budget | Run tek bir sürüme bağlı |
| memory_fact | Kaynaklı bilgi (D-050) | scope, org_node_id, subject_account_id (ops.), type, text, valid_from, valid_to, status | Kaynaksız fact yok; kayıtlardan okunabilen güncel değerler (durum, tutar, tarih) yazılmaz (N03) |
| connection | Bağlı hesap | connector_id, principal_type, owner, scopes, status | tenant_service ve user_delegated ayrı (D-086) |
| credential | Şifreli sır (D-092) | ciphertext, key_version | tenant_data_key ile şifreli; API, log ve modele asla dönmez |

### 2.3 Business modules

| Entity | Amaç | Ana nitelikler | Invariant'lar |
|---|---|---|---|
| Account | Firma | name, tax_id, status, owner_membership_id, owning_node_id | Silme yerine arşiv; vergi numarası mükerrerliği uyarılır; durum değişikliği tarihçeli |
| RelationshipType | İlişki türü (konfigürasyon) | name, inverse_name, hierarchical | Kodda sabit iş anlamı yok |
| AccountRelationship | Firmalar arası ilişki | from_account_id, to_account_id, type_id, valid_from, valid_to | Çok seviyeli; hiyerarşik türde döngü yok |
| Contact | İlgili kişi | account_id, name, email, phone | KVKK kişisel veri sınıfı |
| Activity | Görüşme, e-posta bağı | account_id, project_id (ops.), type, related_ref | — |
| Tag | Etiket | name, color | Anlamı pack/tenant verir; herhangi bir kayda bağlanır |
| ProjectTemplate | Proje şablonu (B5) | name, checklist_templates, request_templates, recurrence | Sürümlü; şablon değişikliği açık projeleri sessizce değiştirmez |
| Project | İş birimi | account_id (ops.), template_id, period_start, period_end, status, stage, due_date, owner_membership_id, owning_node_id | Durum geçişleri sabit; `closed` salt okunur; (şablon, firma, dönem) tekrar üretimi tekildir |
| ProjectMember | Proje ekibi | project_id, membership_id, project_role | Üyelik tek başına izin vermez |
| Task | Görev | project_id (ops.), title, assignee_membership_id, due_date, status | Atanan aktif üye olmalı; gecikme `due_date` ve durumdan türetilir |
| ChecklistTemplate / Checklist / ChecklistItem | Kontrol listesi | template_version, title, done_by, done_at | Checklist şablon sürümünün kopyasıdır |
| Note | Serbest not | subject_ref, author, body | Kaydın yetkisini devralır; dış kullanıcıya görünmez |
| DocumentType | Belge tipi ve çıkarım şeması | name, schema_version, validity_rule, sensitivity | Konfigürasyon |
| Document | Belge | document_type_id, account_id, project_id (ops.), request_id (ops.), source_channel | Güvenilmeyen içerik olarak etiketli |
| DocumentVersion | Dosya sürümü | file_id, hash, version_no | Değişmez |
| DocumentRequestList | Talep listesi | subject (account veya project), template_version | Herhangi bir proje ya da firmaya bağlanır |
| DocumentRequest | İstenen belge | list_id, document_type_id, state (requested, received, not_applicable), due_date, requested_from | `not_applicable` gerekçe ister; `received` en az bir belge sürümü bağlar; "eksik" = hâlâ `requested` |
| Review | Genel inceleme ve onay | subject_ref (document_version veya kayıt), reviewer, decision (approved, rejected), note | Verilen karar değişmez; yeni inceleme eklenir. Sektöre özgü alan taşımaz |
| Report | Rapor taslağı/sürümü | account_id, project_id, period, version, status (draft, approved) | Onaylanan sürüm değişmez |
| ReportSource | İfadenin kaynağı | report_id, section_ref, source_type, source_id | Kaynaksız ifade işaretlenir |

### 2.4 Diagram: organization ve access

```mermaid
erDiagram
  tenant ||--o{ membership : has
  app_user ||--o{ membership : joins
  tenant ||--o{ org_node : owns
  org_node ||--o{ org_node : parent
  org_node |o--o{ membership : home
  membership ||--o{ role_assignment : holds
  role ||--o{ role_assignment : assigned
  org_node |o--o{ role_assignment : bounds
  role ||--o{ role_grant : contains
  membership ||--o{ delegation : gives
  service_identity ||--o{ delegation : receives
  org_node {
    uuid tenant_id
    string type
    uuid parent_id
  }
  role_grant {
    string permission_key
    string scope
    string condition
  }
  membership {
    uuid tenant_id
    uuid user_id
    string type
    string status
  }
```

### 2.5 Diagram: module metadata, dynamic fields, packs

```mermaid
erDiagram
  module_manifest ||--o{ module_state : instantiated
  module_manifest ||--o{ entity_definition : declares
  entity_definition ||--o{ field_definition : extends
  field_definition ||--o{ custom_field_index : indexed
  entity_definition ||--o{ config_version : presents
  pack ||--o{ pack_version : publishes
  pack_version ||--o{ apply_journal : applied
  apply_journal ||--o{ config_version : produces
  tenant_override }o--|| config_version : overlays
  field_definition {
    uuid field_id
    string type
    string status
    string owner_pack
  }
  custom_field_index {
    uuid tenant_id
    uuid field_id
    uuid record_id
    string value_text
    decimal value_num
  }
```

`module_manifest` ve `entity_definition` kodda yaşar (build'de üretilen katalog); diğerleri tenant verisidir.

### 2.6 Diagram: agent model

```mermaid
erDiagram
  agent_definition ||--o{ agent_version : versions
  agent_version ||--o{ agent_trigger : configured
  agent_version ||--o{ agent_run : executes
  agent_trigger |o--o{ agent_run : starts
  conversation |o--o{ agent_run : hosts
  agent_run ||--o{ agent_step : records
  agent_step ||--o| tool_effect : intends
  agent_step |o--o| proposed_action : proposes
  proposed_action ||--o{ approval : requires
  agent_run {
    string status
    string lease_token
    decimal budget
    boolean tainted
  }
  tool_effect {
    string idempotency_key
    string status
    string external_ref
  }
  proposed_action {
    string action_key
    string args_hash
    string status
  }
```

- Step: `llm | tool | wait`; (run, seq) tekil. Model cevabı tool çalışmadan önce kaydedilir; tool için önce `intent`, sonra sonuç (`succeeded | failed | unknown`) (D-054, [N04](../research/notes/04-durable-execution-and-jobs.md)).
- ProposedAction yaşam döngüsü: kanonik durum listesi ve her geçişi kimin yazabileceği [AI_ARCHITECTURE](../ai/AI_ARCHITECTURE.md) §5'tedir (`proposed`, `validated`, `awaiting_approval` veya `auto_approved`, `executing`, `executed`, `failed`, `outcome_unknown`, `rejected`, `expired`, `reverted`). Preview'deki kayıt sürümleri değiştiyse onay geçersizdir, yeni preview üretilir.
- Onay (D-053): action sınıfı modül manifestinin sabit özelliğidir; otonomi kademesi (taslak → satır içi onay → geri alınabilir otomasyon → bütçeli otonom) **tenant politikasıdır** ve sınıf, geri alınabilirlik, dış etki, tutar ve taint'ten hesaplanır. `tainted` run'da yazma ve dış eylem onaya yükselir (D-091). Connector üzerinden dış sisteme yazma varsayılan onaylıdır; tenant belirli action'lar için gevşetebilir. Sağlayıcının yüksek riskli saydığı alanlarda (kişilerin finansı, geçimi, istihdamı, hukuki hakları) tenant insan onayını kapatamaz.
- Journal, pg-boss üstünde **ince bir katmandır** ve yalnız ajan çalışmasının durumunu tutar (lease, fencing token, tool niyeti/sonucu, idempotency key); genel amaçlı workflow motoru değildir. Seçilen runtime kendi kalıcılığını getirirse daha da incelebilir (D-054, PoC-1).
- Runtime ne olursa olsun conversation ve run kayıtlarında **doğruluk kaynağı bizim veritabanımızdır**; runtime'ın oturum deposu önbellek sayılır ([RUNTIME_BOUNDARIES](../ai/RUNTIME_BOUNDARIES.md)).
- M1'de (A5–A6) aynı journal etkileşimli asistan için kullanılır; lease/trigger dayanıklılığı M3'te (C1) tamamlanır [Öneri].

### 2.7 Diagram: memory

```mermaid
erDiagram
  episode ||--o{ fact_source : cited
  memory_fact ||--o{ fact_source : supported
  memory_fact |o--o| memory_fact : supersedes
  memory_fact ||--o{ memory_embedding : embedded
  document_version ||--o{ document_chunk : split
  document_chunk ||--o{ chunk_embedding : embedded
  memory_fact {
    uuid tenant_id
    string scope
    uuid org_node_id
    string status
    datetime valid_from
    datetime valid_to
    datetime recorded_at
    datetime superseded_at
  }
  memory_embedding {
    string model
    int dimension
  }
```

- Fact statüsü: `proposed | active | disputed | retracted`; çift zamanlı (geçerlilik ve kayıt zamanı). `tainted` kaynaktan onaysız kalıcı fact yazılmaz (N09).
- Görünürlük kapsamı organizasyon ağacını izler: `organization | department | team | user | agent` (D-050). M2'de (B6) firma ve kullanıcı fact'leri ile hybrid retrieval gelir; firma fact'i `subject_account_id` taşır ve firmayı göremeyen göremez (PoC-7 gecikirse yalnız hafıza M3'e kayar; rapor taslağı hafızaya bağlı değildir); diğer kapsamlar sonradan açılır [Öneri].
- Silme: episode, fact, embedding, türetilmiş özet ve cache birlikte silinir (N03). Retrieval'da tenant ve kaynak kayıt yetkisi sıralamadan önce uygulanır (N05 §5.4, D-050).

### 2.8 Diagram: audit

```mermaid
erDiagram
  audit_event }o--o| agent_run : correlates
  audit_event }o--o| conversation : correlates
  audit_event }o--o| proposed_action : correlates
  audit_event }o--o| approval : references
  audit_event }o--o| support_grant : under
  audit_event {
    uuid tenant_id
    datetime occurred_at
    string actor_type
    string actor_id
    uuid on_behalf_of
    string action_key
    string resource_type
    uuid resource_id
    string outcome
    string reason
    jsonb field_changes
    jsonb content_refs
    string prev_hash
  }
```

`actor_id` metindir ve veritabanı onu transaction'ın açıldığı aktörden yazar: insan için **membership id** (tenant içinde özne üyedir), ajan için service identity id, sistemin kendi işi için `system:<ad>`. `on_behalf_of` user id'dir ([audit README](../../packages/audit/README.md)). `prev_hash` henüz yoktur (§8).

### 2.9 Diagram: integration

```mermaid
erDiagram
  connector_definition ||--o{ connection : instantiated
  connection ||--o| credential : secured
  connection ||--o{ sync_cursor : tracks
  connection ||--o{ webhook_subscription : registers
  webhook_subscription ||--o{ webhook_inbox : receives
  connection ||--o{ external_link : maps
  connector_definition ||--|| data_policy : declares
  connection {
    uuid tenant_id
    string principal_type
    uuid owner_membership_id
    string status
  }
  data_policy {
    boolean llm_allowed
    int retention_days
    int derived_ttl_days
  }
```

- Sözleşme [N09](../research/notes/09-integration-hub-and-marketing-repos.md) §7'ye dayanır; her connector veri politikası taşır (D-082, [N10](../research/notes/10-platform-api-access-constraints.md) §F4).
- Aşamalar (D-083): C3 Microsoft 365 ve IMAP/SMTP; M5 Gmail yalnız gönderim + `drive.file`, Telegram, bir ödeme sağlayıcısı. E-belge entegratörü V1 dışındadır.
- Cursor yalnız batch commit edilince ilerler; `(connection, external_id)` ve `(connection, delivery_id)` tekildir.

### 2.10 Diagram: CRM ve iş yönetimi

```mermaid
erDiagram
  Account ||--o{ AccountRelationship : "from"
  Account ||--o{ AccountRelationship : "to"
  RelationshipType ||--o{ AccountRelationship : "types"
  Account ||--o{ Contact : "has"
  Account |o--o{ Project : "served"
  ProjectTemplate |o--o{ Project : "creates"
  Project ||--o{ ProjectMember : "staffed"
  Project |o--o{ Task : "contains"
  Project ||--o{ Checklist : "uses"
  ChecklistTemplate |o--o{ Checklist : "instantiates"
  Checklist ||--o{ ChecklistItem : "lists"
  Project {
    uuid account_id
    date period_start
    date period_end
    string status
    date due_date
  }
```

### 2.11 Diagram: belge, talep, inceleme ve rapor

```mermaid
erDiagram
  Account |o--o{ DocumentRequestList : "has"
  Project |o--o{ DocumentRequestList : "has"
  DocumentRequestList ||--o{ DocumentRequest : "lists"
  DocumentType ||--o{ DocumentRequest : "types"
  DocumentRequest |o--o{ Document : "fulfilled"
  Document ||--o{ DocumentVersion : "versions"
  DocumentVersion ||--o{ extraction : "extracted"
  DocumentVersion ||--o{ Review : "reviewed"
  Project ||--o{ Report : "summarized"
  Report ||--o{ ReportSource : "cites"
  DocumentRequest {
    string state
    date due_date
    string reason
  }
```

### 2.12 Diagram: model gateway

```mermaid
erDiagram
  provider_credential ||--o{ endpoint_grant : backs
  routing_policy ||--o{ endpoint_grant : resolves
  budget ||--o{ endpoint_grant : caps
  agent_run ||--o{ endpoint_grant : uses
  agent_run ||--o{ usage_record : incurs
  endpoint_grant ||--o{ usage_reconciliation : settled
  usage_reconciliation ||--o{ usage_record : writes
  endpoint_grant {
    uuid tenant_id
    string model_profile
    decimal spend_limit
    datetime expires_at
    string status
  }
  usage_reconciliation {
    uuid grant_id
    decimal reported_cost
    decimal estimated_cost
    string status
  }
```

| Entity | Amaç | Invariant'lar |
|---|---|---|
| provider_credential | Sağlayıcı anahtarı: platform anahtarı veya tenant BYOK (M4) | Tenant BYOK tenant kapsamlı ve şifreli; platform anahtarı ayrı global tablo. BYOK'ta paylaşılan kapasiteye düşme kapalı (D-043) |
| routing_policy | Tenant × ajan × görev profili → sağlayıcı, model, bölge | Tenant veri politikasını zorlar |
| budget | Harcama sınırı ve rezervasyon | Süreç içi çağrıda çağrı öncesi rezervasyon |
| endpoint_grant | Harici runtime'a verilen uç nokta izni (yalnız böyle bir runtime kullanılırsa) | Kısa ömürlü veya harcama sınırlı; tek tenant ve aktör |
| usage_reconciliation | İzin kullanımının sağlayıcı verisiyle mutabakatı | Runtime'ın maliyet alanı tahmindir; faturalama sağlayıcı verisine dayanır |
| usage_record | Kullanım defteri | Yalnız eklemeli |

Sınırlar [RUNTIME_BOUNDARIES](../ai/RUNTIME_BOUNDARIES.md) dokümanındadır. Süreç içi çağrılar `ModelPort` üzerinden gider; harici runtime modeli kendi çağırdığı için politika izin verilirken, ölçüm mutabakatla uygulanır.

## 3. Ortak kurallar (cross-cutting)

1. **Tenant.** Tenant'a ait her tabloda `tenant_id` zorunludur; FORCE RLS ikinci savunma hattıdır (D-061, D-062). İlişki ve tekillikler `tenant_id` içerir (N05 §2.4). Global istisnalar (app_user, plan, connector kataloğu) açık allowlist'tedir.
2. **Kimlik.** İç id değişmez, opak ve global tekildir (UUIDv7 önerisi, N05 §5.2). İnsan okur numara (proje, rapor) ayrı alandır: tenant içinde seri bazında [Öneri]. V1'de yasal boşluksuz numara gerektiren belge üretilmez.
3. **Silme / değişmezlik.** Master data (Account, DocumentType) arşivlenir. Kalıcı silme yalnız onaylı purge akışıdır (N08 §9d). Kişisel veri silme talebi ile belge saklama yükümlülüğünün kesişimi hukuk sorusudur.
4. **Yaşam döngüsü ve değişmezlik.** Kesinleşen kayıt düzenlenmez. Proje: `draft → active → in_review → closed`; kapalı projenin görevleri, talepleri ve incelemeleri salt okunurdur. Yeniden açma ayrı izinli, gerekçeli ve audit'li bir action'dır [Öneri]. Onaylanan rapor ve verilen inceleme kararı değişmez. Bu kurallar **opsiyonel ayar değildir** (N08 §6); pack'in `stage` etiketleri durumları gevşetemez.

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> active
  active --> in_review
  in_review --> active : rework
  in_review --> closed
  closed --> active : reopen
```

5. **Belge değişmezliği.** `DocumentVersion` ve dosya değişmez; yeni yükleme yeni sürümdür. İnceleme belirli bir sürüme bağlanır. Reddedilen belgenin talebi gerekçeyle `requested` durumuna döner [Öneri].
6. **Para.** V1'de finans entity'si yoktur. Kullanım maliyeti ve tutar tipli özel alanlar decimal + para birimi taşır; JSON'da string (N08 §9b).
7. **Dönem.** Proje dönemi açık tarih aralığıdır (`period_start`, `period_end`); takvim ayı/yılı varsayılmaz. Dönemsel iş, şablondan tekrar eden projedir (D-110).
8. **Çok şirket / şube.** Şirket/şube kısıtı rol atamasının alt ağaca bağlanmasıyla sağlanır (§5). Account tenant genelinde ortaktır [Öneri].
9. **Tarihçe.** Vergi kimliği, unvan, firma durumu ve ilişkisi gibi alanlarda geçerlilik aralıklı tarihçe; onaylı raporlar o anki değerin snapshot'ını taşır [Öneri].
10. **Idempotency.** Her yazma komutu çağıranın idempotency key'ini taşır; aynı key + farklı parametre hatadır. Ajan adımında key `tenant:run:step_seq:tool` biçimindedir (N04 §4.2).
11. **Optimistic concurrency.** Değiştirilebilir kayıtlar `version` taşır; komut beklenen sürümü bildirir, uyuşmazlık çakışma döner. Toplu görev atamasında her kayıt için sürüm denetlenir [Öneri].
12. **Event.** Event, iş verisiyle aynı transaction'da **pg-boss'un transaction bağdaştırıcısıyla** yazılır ve publish/subscribe ile dağıtılır; kendi outbox tablomuz yoktur (D-011). Bizde kalan: event zarfı (`event_id, type, version, tenant_id, actor, occurred_at, payload`) ve tüketici tarafında `processed_event` kaydı.
13. **Sahiplik damgası.** Kapsamlanan kayıtlar `owner_membership_id` ve (varsa) `owning_node_id` (ekip veya departman düğümü) taşır [Öneri].
14. **Yerelleştirme.** TR/EN; İ/ı, sıralama ve arama için locale bilinci (D-014).

## 4. Module metadata modeli

### 4.1 Code-first çekirdek ve metadata uzantı (D-012)

| Code-first (tipli, test'li, migration'lı) | Metadata (tenant konfigürasyonu) |
|---|---|
| Tenant, kimlik, politika motoru | Özel alan, etiket, yardım metni |
| Yaşam döngüsü ve değişmezlik, numaralama | View, filtre, kolon seti, form düzeni |
| Core entity'ler (Account, Project, Task, Document, DocumentRequest, Review) | Aşama, etiket, terminoloji, neden kodu |
| Domain action/query ve invariant'lar | Dashboard, rapor ve çıktı şablonu |
| Yetki kataloğu, AI action tanımları | Rol preset'i, pack, ajan şablonu |

Metadata bir çekirdek invariant'ını gevşetemez; tenant kodu, ham SQL, `eval` yoktur (D-003); "custom object" V1'de yoktur (N08 §9a).

### 4.2 Module manifest (D-047)

`id, version, platformRange, dependsOn, integratesWith, entities (extensible, izinli alan tipleri, veri sınıfı), links, queries, actions, events (sürümlü), permissions, rolePresets, settingsSchema, uiContributions, automationTriggers, migrations, lifecycle (onEnable, onDisable, exportTenantData)` (N08 §9c).

Her action (sınıf, geri alınabilirlik ve dış etki manifestte sabittir; onay kademesi değildir, D-053): stable id + sürüm, açıklama, input/output şeması (tenant özel alanları runtime'da eklenir), gereken izin, etki sınıfı `READ | SEARCH | WRITE | DESTRUCTIVE`, `preview()`, preconditions, idempotency, telafi/geri alma (`reversible`), dış etki (`egress`), yüksek riskli alan işareti, audit. Onay kademesi tenant politikasında hesaplanır (§2.6). Değişmezlik taşıyan kayıtlar (kapalı proje, onaylı rapor, verilmiş inceleme kararı) için generic update/delete üretilmez.

### 4.3 Özel alanlar (D-071, PoC-5)

| Konu | Model |
|---|---|
| Tanım | `field_definition`: değişmez `field_id`, entity, tip, etiket (TR/EN), validation, zorunluluk, `indexed`/`unique`, görünürlük, hassasiyet, `owner_pack`, status |
| Yetki | Alan, kaydın iznini devralır; hassas işaretli alan ek izin ister |
| Değer | Kayıtta `custom` JSONB, anahtar = `field_id` (ad değil) |
| İndeksli/benzersiz | Tipli yan tablo `custom_field_index`, aynı transaction'da |
| İlişki alanı | JSON'da değil, FK'li link tablosunda [N08 §9b] |
| Yazım | Tanımdan üretilen tek validator; import dahil ikinci yol yok |
| Evrim | Tip değişmez: yeni alan + önizlemeli backfill. Silme yerine `archived` |
| Rapor | Tanımdan üretilen tipli view; flatten replica sonradan |
| AI | Query registry alanı etiketi, tipi ve izniyle manifest keşfinde sunar; sorgu AST'si `field_id`'ye derlenir (D-046; M1'de doğrulanır). Tenant'ın yazdığı etiket/açıklama modele talimat değil veri olarak gider |
| Limit | Entity başına alan ve indeksli alan sayısı sınırlı; değerler PoC ile |

Bilinen riskler: JSONB için zayıf planner istatistiği, büyük JSON yeniden yazımı, yan tablo kayması (uzlaştırma işi + test), DB seviyesinde tip/FK garantisi olmaması, indekssiz sıralamanın yavaşlığı, RLS altında bazı indekslerin kullanılamaması ihtimali (N05 §2.5, doğrulanmadı).

View, form ve dashboard sürümlü `config_version` kayıtlarıdır. Etkin konfigürasyon tek ve görünür bir katmanlamayla çözülür: modül varsayılanı → pack → tenant override [Öneri].

### 4.4 Modül yaşam döngüsü (D-073)

```mermaid
stateDiagram-v2
  deployed --> entitled : license
  entitled --> enabled : enable
  enabled --> entitled : disable
  entitled --> purged : purge
```

- **Enable:** dependency planı gösterilir ve onaylanır; seed idempotenttir.
- **Disable:** menü, API, AI aracı, automation ve event tüketicisi durur; veri ve özel alanlar aynen kalır. Enabled bağımlısı varsa reddedilir; açık iş varsa engellenir/uyarılır. Kaçan event politikası modül tarafından ilan edilir.
- **Purge:** ayrı, onaylı; önce export ve saklama süresi. Migration'lar modül durumundan bağımsız tüm tenant'larda koşar (N08 §9d).

### 4.5 Industry Pack (D-070)

Pack **yalnız veridir** (JSON + JSON Schema). İçerik:

- enabled/disabled modules; default roles ve permissions; entity schema extensions ve custom fields
- **terminology** (çekirdek entity ve alanlar için locale başına etiket seti)
- project templates (recurrence dahil), checklist templates, document-request templates, tags
- forms, views, dashboards, report templates
- agent templates (M3'ten itibaren) ve workflow templates (M5'ten itibaren); yalnız modülün ilan ettiği trigger/action'lar. Pack v0'da ikisi de yoktur
- industry rules (modülün sunduğu parametre kataloğundan deklaratif değerler)
- integration configurations (sır içermez), onboarding questions, document schemas, localization
- opsiyonel demo data (ayrı bayrak)

| Konu | Kural |
|---|---|
| Kimlik ve sürüm | Her obje kararlı `universalId` + `ownerPack`; pack semver, `platform/module version range` |
| Bağımlılık | `dependsOnPacks` döngüsüz; `conflictsWith` |
| Validation | Şema, referans bütünlüğü, modül bağımlılığı, limit, yetki genişletme ve yan etkili automation taraması, checksum/imza |
| Dry-run | create / update / archive / conflict listesi, etkilenen kayıt sayısı, yeni yetkiler, açılacak automation'lar |
| Apply | Tek plan, idempotent, insan onayı, apply journal + audit |
| Upgrade | Three-way: son uygulanan pack ↔ tenant hali ↔ yeni sürüm; tenant değişikliği kazanır, çakışma sorulur |
| Rollback | Yalnız konfigürasyon; veri geri alma vaadi yok; veri yazılmış alan arşivlenir |

**Pack değiştirme garantileri:** kayıt, kolon veya veri silmez; alan tipini değiştirmez; tenant düzenlemesini sessizce ezmez; kapalı projeye, onaylı rapora, kullanılan numara serisine dokunmaz; açık projelerin kontrol ve belge talebi listesini onaysız değiştirmez; kaldırıldığında çekirdek nötr adlarıyla çalışmaya devam eder; atanmış rolü kaldırmaz, yetkiyi sessizce genişletmez; dışa etkili automation'ı onaysız açmaz; eski pack'in alanlarını yok etmez (N08 §9c).

**Terminoloji katmanı.** Etiket çözümü locale başına: çekirdek varsayılanı → pack `label_set` → tenant override. Anahtarlar kararlıdır (`entity.project.singular`, `field.project.due_date`); etiket değişikliği veriyi, API'yi ve izinleri değiştirmez. Asistan etiketleri eş anlamlı olarak çözer ("iş dosyası" = `Project`); etiket metni modele talimat değil veridir.

**Pack v0 "profesyonel hizmetler" — veri olarak örnek** (genel ve temsilidir; hiçbiri pilot şirketten alınmamıştır):

```json
{
  "id": "professional-services",
  "version": "0.1.0",
  "terminology": { "tr": { "entity.project.singular": "İş dosyası",
                           "entity.account.singular": "Müşteri firma" } },
  "roles": ["partner-manager", "specialist", "assistant", "org-admin", "client-user"],
  "relationshipTypes": [{ "key": "parent-subsidiary", "hierarchical": true },
                        { "key": "representative", "hierarchical": false }],
  "projectTemplates": [{ "key": "periodic-service", "recurrence": "quarterly",
                         "checklists": ["opening", "period-close"],
                         "documentRequests": ["agreement", "authorization", "period-statement"] },
                       { "key": "one-off-advisory", "recurrence": null,
                         "checklists": ["opening"], "documentRequests": ["agreement"] }],
  "checklistTemplates": [{ "key": "period-close",
                           "items": ["Belgeleri gözden geçir", "Açık notları kapat", "Özet hazırla"] }],
  "documentTypes": [{ "key": "agreement", "fields": ["parties", "start_date", "end_date"] },
                    { "key": "authorization", "fields": ["authorized_person", "valid_until"] },
                    { "key": "period-statement", "fields": ["period", "currency", "total"] }],
  "customFields": [{ "entity": "Task", "key": "finding_severity", "type": "enum",
                     "options": ["low", "medium", "high"] },
                   { "entity": "Project", "key": "risk_level", "type": "enum",
                     "options": ["low", "medium", "high"] }],
  "tags": ["bulgu", "risk"]
}
```

Bulgu, pack'te `bulgu` etiketli ve önem alanlı bir görev; risk, proje üzerinde bir özel alandır [Öneri]. Çekirdek bunlara özel davranış eklemez. Roller çalışan anahtarlardır; `client-user` yalnız dış kullanıcı kapsamıyla atanır (C4).

AI onboarding (M3, C5): cevaplar → tipli pack + tenant override → doğrulama → diff önizleme → insan onayı → apply journal (D-072).

## 5. Organization, kullanıcı ve rol modeli (D-060, D-063)

- **Çoklu üyelik.** Bir `app_user` birden çok tenant'a `membership` ile bağlanır. Oturum tek aktif tenant taşır; tenant context yalnız doğrulanmış üyelikten türer, istek gövdesinden veya model argümanından asla (N05 §2.2).
- **İzin.** `module.resource.action`, kodda katalog, deploy ile senkron. Rol = grant kümesi; grant = (permission, scope, condition). Rol ataması isteğe bağlı olarak organizasyon ağacında bir alt ağaca bağlanır. Sistem rol preset'leri + tenant rolleri. Birden çok rol additive birleşir; deny yoktur. Superuser bypass yerine denetlenen break-glass [Öneri, N12].
- **Uygulama (D-060, D-026):** yetki kuralları politika portumuzun arkasındaki CASL ile değerlendirilir. Organizasyon ağacı, kapsam çözümü, rol atamaları, roller ve service identity kendi tablolarımızdır; auth tabloları (Better Auth) kütüphanenindir ve organizasyon/rol kaynağı olarak kullanılmaz.
- **Tek ağaç (D-060):** tüzel kişi → şube → departman → ekip. Departman ayrı bir eksen değil, ağaçta bir düğümdür.
- **Kapsam çözümü** (sonuç, atamanın bağlı olduğu alt ağaçla kesiştirilir):

| scope | Kayıt görünür, eğer |
|---|---|
| own | sahibi bu üyelikse |
| team | owning_node üyenin ekip düğümlerinden biriyse |
| department | owning_node üyenin departman düğümünün alt ağacındaysa |
| organization | tenant içindeyse |

- **Şirket/şube kısıtı:** rol atamasının `org_node` bağı yeterlidir; ayrı mekanizma yoktur. Örnek: "yönetici, yalnız X şubesi".
- **Koşullar** (kodda küçük katalog): `status_in`; [Öneri] `project_member` (proje ekibindekiler görür; proje ekibi organizasyon ekibinden farklı olabilir).
- Görev, belge, talep, inceleme ve rapor görünürlüğü bağlı oldukları proje veya firmadan türer; atanan kullanıcı kendi görevini görür [Öneri]. Sahipliği olmayan ortak veride (belge tipi, şablon) yalnız `organization` anlamlıdır; her entity manifestte desteklediği kapsamları ilan eder [Öneri]. Beyansız entity CI'da hata verir (N12 dersi).
- **Karar sırası:** tenant → entitlement ve modül enabled → permission → atama alt ağacı → scope + condition → alan hassasiyeti. Aynı filtre liste, export, aggregate, arama ve vektör sorgusunda kullanılır. Karar nedeni (`explain`) döner; "neden erişebiliyor" ekranı bunu gösterir.
- **Dış kullanıcı (C4).** `membership.type = external`, varsayılan sıfır kapsam. Ayrı kapsam türü `account` (`external_access` ile bir Account'a bağlı): kullanıcı yalnız o firmanın belge taleplerini ve kendi yüklemelerini görür, belge yükler. Proje, görev, inceleme, not, rapor ve hafıza görünmez; kendi yüklemesini onaylayamaz; iç rol atanamaz. Yüklediği içerik güvenilmeyendir (taint). İlişkili firmalar kapsama girmez [Öneri]. Bu kapsamın ayrı sızıntı testi vardır.
- **Ajan/service identity.** Kullanıcı adına çalışmada etkin hak = kullanıcı ∩ ajan (her izinde dar olan kapsam). Otonom ajan yalnız kendisine atanmış grant'lar; sorumlu insan zorunlu. Yetki her tool çağrısında yeniden hesaplanır; arka plan işi tenant + aktör taşımadan çalışmaz.
- **Delegation.** V1'de yalnız insan → ajan, süreli ve izin alt kümesiyle. İnsan → insan vekalet ertelenir [Öneri].
- **Departman** kendi başına izin vermez; `department` kapsamını ve rol atamasının bağlanabileceği düğümü tanımlar.

## 6. Audit modeli

- **Ne kaydedilir:** her yazma action'ı, reddedilen denemeler, onay kararları, yetki/konfigürasyon değişikliği, destek erişimi, export/purge, dışa gönderim.
- **Who:** `actor_type = human | agent | system | support` (break-glass erişimi ayrıca işaretlenir) (entegrasyon kaynaklı işler service identity ile), `actor_id`, `on_behalf_of`. **What:** action id + sürüm, kaynak kayıt. **When:** sunucu zamanı. **Why:** kullanıcı gerekçesi, trigger, destek nedeni.
- **İçerik (D-065):** iş kayıtları için alan düzeyinde before/after, aynı izolasyona tabi tenant verisi olarak; hassas alanlar maskelenir. Prompt, model yanıtı, belge ve hafıza içeriği audit'e (ve log/iz'e) **kopyalanmaz**, id ile referans verilir; sır yazılmaz. Saklama süresi tenant ayarıdır (O-15).
- **Korelasyon:** request_id, conversation_id, agent_run_id, step_seq, proposed_action_id, approval_id, idempotency_key. Bir zincir yalnız DB'den yeniden kurulabilmeli (N04 T9).
- **Tamper evidence:** uygulama rolü UPDATE/DELETE yapamaz. [Öneri] tenant başına hash zinciri + periyodik dış kopya; yazma serileştirme maliyeti ölçülmeli.
- Audit kuyruk saklama süresinden, usage_record'dan ve uygulama loglarından ayrıdır. Tenant'sız platform olayları ayrı platform audit'indedir.

## 7. V1'de bilinçli olarak modellenmeyenler

| Kapsam dışı | Açık bırakan uzantı noktası |
|---|---|
| Sektöre özgü çekirdek kavramlar (bulgu, risk kaydı, özel analiz ve denetim algoritmaları) | Pack konfigürasyonu; kod gerektiriyorsa ayrı karar |
| Zaman kaydı, saatlik ücretlendirme, hizmet faturası, tahsilat (D-085, D-110) | Project ve Task üzerine sonradan ayrı modül; action/event sözleşmesi |
| E-belge entegrasyonu | Connector sözleşmesi |
| Muhasebe ve finans entity'leri | İkinci pack veya ayrı modül |
| Veri taşıma aracı; CSV/Excel içe aktarma (M4) | Action registry üzerinden import job |
| Stok, satış, satın alma (ikinci pack, M6) | Module manifest, links, `Account` ortak |
| Bordro, İK | membership'ten ayrı person/employee modülü |
| Marketing, sosyal medya (D-084) | Account + Activity + connector |
| Custom object, Module Builder (D-074) | entity_definition soyutlaması |
| Workflow Builder, Agent Studio (M5) | action registry + agent_definition konfigürasyon |
| Knowledge graph (D-051), ReBAC motoru (D-060) | memory_fact subject/predicate alanları; resource_share |
| Abonelik faturalama (M4) | entitlement + usage_record |

## 8. Açık modelleme soruları

M1'i bloke etmez; ilgili artımda ADR ile kapanır.

1. Sahiplik değişince eski kayıtların `owning_node_id` damgası taşınır mı? (A2)
2. app_user tenant dışı olduğundan giriş öncesi sorgular hangi DB rolüyle yapılır? (A1)
3. Audit hash zinciri gerekli mi; audit saklama süresinin asgarisi ne (O-15)?
4. Hangi action'lar sağlayıcının "yüksek riskli alan" tanımına girer (D-053)? (C2)
5. Giriş öncesi sorgular için önerilen rol `app_auth`'tur (soru 2): [ADR-0025](../decisions/adr/0025-pre-login-database-role.md). `[Koordinatör kararı, owner onayı artım sonunda]`
6. `FORCE ROW LEVEL SECURITY` altında data migration'ların ilk backfill'den önce tasarlanması gerekir.
7. İş kuyruğu tabloları RLS dışındadır. Payload yalnız kimlik taşır ve tenant veritabanında yeniden doğrulanır.
8. Davet, parola sıfırlama ve e-posta doğrulamanın M1'de görevi yoktur.
9. Bir tenant'ın her biri organizasyon ağacında kök olan birden çok tüzel kişisi olabilir. Yetkilendirme tek kök varsaymamalıdır.

## 9. Açık çelişkiler

Karar matrisi, yol haritası ve bu model arasında bilinen açık çelişki yok.
