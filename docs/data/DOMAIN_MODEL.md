Durum: Proposed — Phase 0, 2026-12-22

# Domain Model — AI Business OS (kavramsal)

> Bu doküman kavramsal modeldir; SQL, migration veya ORM kodu içermez. Kanonik karar kaynağı [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) dosyasıdır (D-0xx). `[Öneri]` etiketli maddeler bu dokümanın modelleme önerisidir, henüz karar değildir.
>
> **İlk dikey (D-107, Accepted):** denetim ve profesyonel hizmet şirketleri. Pilot, mevcut şirkete benzeyen firmalardır; ürün mevcut iç sistemin kopyası değildir. **Ekip (D-108, Accepted):** tek insan geliştirici ve AI ajanları. Kilometre taşı ve artımların (A1–A6, B1–B7, C1–C7) geçerli tanımı [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md). Aşağıdaki iş modeli domain keşfiyle ([PRD](../product/PRD.md)) doğrulanacaktır.

Kanıt notları: [N03](../research/notes/03-memory-and-retrieval.md) · [N04](../research/notes/04-durable-execution-and-jobs.md) · [N05](../research/notes/05-authz-tenancy-supabase.md) · [N07](../research/notes/07-observability-evals-document-parsing.md) · [N08](../research/notes/08-erp-metadata-references.md) · [N09](../research/notes/09-integration-hub-and-marketing-repos.md) · [N10](../research/notes/10-platform-api-access-constraints.md) · [N12, mevcut iç sistem](../research/notes/12-dgs-readonly-review.md).

## 0. Terimler

| Terim | Anlam |
|---|---|
| Tenant | Platform müşterisi olan şirket/kurum; izolasyon sınırı. Yetki kapsamındaki `organization` = tenant'ın tamamı |
| Legal entity | Tenant içindeki tüzel kişilik (bir tenant birden çok şirket işletebilir) |
| Org node | Tek organizasyon ağacının düğümü: tüzel kişi → şube → departman → ekip (D-060) |
| Party / counterparty | Tenant'ın hizmet verdiği veya ilişkili olduğu dış firma |
| Engagement ("iş dosyası") | Bir firma için, bir dönemde yürütülen iş |
| Action / Query | Registry'de bir kez tanımlanan yazma / okuma işlemi (D-013) |
| Principal | İşlemi yapan kimlik: üye, ajan service identity, entegrasyon, sistem, destek |

## 0.1 Genellik kuralı (D-107)

Her entity ve alan şu sorudan geçer: **"Başka bir profesyonel hizmet şirketi de buna ihtiyaç duyar mı?"** Geçmeyen ya tenant konfigürasyonuna iner (özel alan, belge tipi, kontrol listesi şablonu, ilişki türü, durum/aşama etiketi, bayrak kuralı) ya da kapsam dışında kalır.

**Kapsam dışı (D-107):** mevcut iç sisteme özgü analiz araçları; ona özgü denetim algoritmaları; ona özgü sektörel iş mantığı; ondan taşınan kod, metin, şablon veya veri. Bunlar pilot şirketin kendi mevcut sisteminde kalır. Stok, satış, satın alma ikinci pack'e ertelenmiştir (§7).

## 1. Bounded contexts ve context map

```mermaid
flowchart TB
  PLT["Platform: tenancy and entitlement"]
  IAM["Identity and Access"]
  ORG["Organization"]
  MOD["Module Registry and Metadata"]
  subgraph BIZ["Business modules"]
    PTY["Parties"]
    ENG["Engagements and Tasks"]
    DOC["Documents"]
    REV["Reviews and Findings"]
    RPT["Reports"]
    FIN["Service Invoicing - optional"]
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
  PTY --> ENG
  ENG --> DOC
  DOC --> REV
  REV --> RPT
  ENG --> RPT
  ENG --> FIN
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
| Platform | Tenancy, hak | tenant, plan, entitlement, support_grant, break_glass_access, tenant_data_key, processed_event | A1 (plan/billing M4) | — → tümü |
| Model Gateway | Model erişimi ve ölçüm | provider_credential, routing_policy, budget, endpoint_grant, usage_reconciliation, usage_record | A5 (BYOK M4) | AI, Documents → sağlayıcılar, Platform |
| Identity & Access | Kimlik ve yetki | app_user, membership, role, grant, role_assignment, service_identity, delegation, resource_share, external_access | A1–A2 (dış kullanıcı C4) | Platform → tümü |
| Organization | Tek organizasyon ağacı | org_node (legal_entity, branch, department, team), position | A1 (position M3) | IAM → yetki kapsamı |
| Module Registry & Metadata | Modül durumu ve konfigürasyon | module_state, field_definition, view/form config, pack, config_version, apply_journal, import_job | A3 registry; B5 özel alan ve pack; B6 içe aktarma | Platform → iş modülleri, AI |
| Parties | Karşı taraf firmalar | party, relationship_type, party_relationship, working_status, contact, address, activity | A3 | Organization → Engagements |
| Engagements & Tasks | İş dosyası ve görev | engagement_type, engagement, engagement_member, checklist_template, checklist, checklist_item, task | A4 | Parties → Documents, Reviews, Reports |
| Documents | Beklenen/gelen belge ve Document Intelligence | document_type, expected_document_template, expected_document, file, document, document_version, extraction, validation_result, review_task, document_link | B1–B3 | Engagements, Integration → Reviews |
| Reviews & Findings | İnceleme, bulgu, risk işareti | review, finding, flag_rule, risk_flag | B4 | Documents → Reports |
| Reports | Kaynaklı rapor | report_template, report, report_source | B7 | Engagements, Reviews → — |
| Service Invoicing (opsiyonel) | Hizmet faturası ve tahsilat | service_invoice, collection, collection_allocation | C7 (pilot ihtiyacına bağlı) | Engagements → muhasebeci dışa aktarımı |
| AI | Konuşma, ajan, hafıza | conversation, agent_*, proposed_action, approval, autonomy_policy, memory_fact, embedding | A5–A6 (hafıza B7; ajan C1–C2) | Registry, IAM → Audit |
| Integration | Dış sistemler | connector, connection, credential, sync_cursor, webhook_inbox | C3 | IAM → Documents, AI |
| Audit | Değişmez iz | audit_event | A1–A6 | tümü → — |
| Notifications | Bildirim | notification, notification_preference | M3 (C1) [Öneri] | event'ler → kullanıcı |

## 2. Core entities

### 2.1 Platform, Identity & Access, Organization

| Entity | Amaç | Ana nitelikler | Invariant'lar |
|---|---|---|---|
| tenant | Müşteri | id, slug, locale, base_currency, status, data_policy | İzolasyon sınırı; silme yalnız export + purge akışıyla |
| entitlement | Lisans hakkı (D-004) | tenant_id, module_key, limits, valid_from, valid_to | Modül enable için gerekli |
| external_access | Dış kullanıcının firma bağı (C4) [Öneri] | membership_id, party_id, expires_at | Yalnız o firmanın iş dosyaları; iç kayıtlar varsayılan görünmez |
| usage_record | Kullanım defteri (sahibi Model Gateway) | tenant_id, actor, agent, model, tokens, cost, occurred_at | Yalnız eklemeli |
| processed_event | Tüketici tarafı yineleme koruması | tenant_id, consumer, event_id | (consumer, event_id) tekil |
| app_user | Global kimlik | id, email, status, auth_ref | Tenant'a ait değil; iş verisi tutmaz. Oturum ve parola tabloları sarmalanan auth kütüphanesinindir (D-026) |
| membership | Kullanıcının tenant'taki varlığı | tenant_id, user_id, type, home_node_id, status | (tenant, user) tekil; pasifse tüm erişim kapanır |
| role_assignment | Rolün üyeye atanması | membership_id, role_id, org_node_id (ops.) | Düğüm verilirse rol yalnız o alt ağaçta geçerli |
| role / grant | İzin seti | role_id, permission_key, scope, condition | permission_key kod kataloğunda olmalı; yalnız allow |
| service_identity | Ajan/entegrasyon kimliği | tenant_id, kind, owner_membership_id, status | İnsan sorumlu zorunlu; wildcard yok |
| delegation | "Kullanıcı adına" hak | membership_id, service_identity_id, permission_subset, expires_at | Delegatörün hakkını aşamaz |
| resource_share | Tekil kayıt paylaşımı | subject, resource_type, resource_id, relation | Tekil paylaşım yalnız ilan edilen kaynak türünde |
| support_grant | Destek erişimi (D-064) | tenant_id, support_actor, reason, approved_by, expires_at | Süreli, tenant onaylı, audit'li |
| break_glass_access | Acil durum erişimi (D-064) | tenant_id, actor, reason, approver_1, approver_2, review | Ayrı yol: iki kişi onayı, otomatik tenant bildirimi, sonradan inceleme |
| tenant_data_key | Tenant veri anahtarı (D-092) | tenant_id, wrapped_key, key_version, destroyed_at | Sarılı saklanır (envelope encryption); tenant silmede imha; şifre metni biçimi için hazır kütüphane sarmalanır (D-092) |
| org_node | Organizasyon ağacı düğümü | type, parent_id, name | Sıra: legal_entity → branch → department → team; döngü yok |
| legal_entity (org_node türü) | Tüzel kişilik | tax_number, country | İş dosyası ve fatura tek legal_entity'ye ait |
| position | Unvan (M3) | title, org_node_id | Yetki vermez [Öneri, N12 dersi] |

### 2.2 Metadata, Documents, AI, Integration

| Entity | Amaç | Ana nitelikler | Invariant'lar |
|---|---|---|---|
| module_state | Tenant'ta modül durumu | module_key, state, version, enabled_at | §4.4 geçişleri |
| field_definition | Özel alan (D-071) | field_id, entity_key, type, validation, indexed, status, owner_pack | field_id ve type değişmez; silme yok, `archived` |
| config_version | View/form/pack sonucu | kind, version, content, author, source | Yayınlanan sürüm değişmez |
| apply_journal | Uygulama günlüğü | plan, previous_values, approved_by | Rollback'in kaynağı |
| document | İş belgesi | document_type_id, engagement_id, party_id, source_channel | Güvenilmeyen içerik olarak etiketli |
| document_version | Dosya sürümü | file_id, hash, version_no | Değişmez |
| extraction | Çıkarım sonucu | method, schema_version, fields, evidence | Yeni deneme yeni kayıt |
| review_task | Çıkarım inceleme kuyruğu (B3) | assignee, failed_checks, decision | Şüpheli alan insan onayı olmadan kesinleşmez (N07) |
| proposed_action | Önerilen işlem (D-049) | action_key, args, args_hash, preview, status | "executed" yalnız backend yazar |
| autonomy_policy | Tenant onay politikası (D-053) | action_key, tier, amount_limit, updated_by | Yüksek riskli alanda insan onayı kapatılamaz |
| approval | İnsan onayı | proposed_action_id, approver, args_hash, expires_at | Tek kullanımlık; onaylanan hash = yürütülen hash |
| agent_definition / agent_version | Ajan konfigürasyonu (D-055) | instructions, allowed_actions, budget | Run tek bir sürüme bağlı |
| memory_fact | Kaynaklı bilgi (D-050) | scope, org_node_id, subject_party_id (ops.), type, text, valid_from, valid_to, status | Kaynaksız fact yok; kayıtlardan okunabilen güncel değerler (durum, tutar, tarih) yazılmaz (N03) |
| connection | Bağlı hesap | connector_id, principal_type, owner, scopes, status | tenant_service ve user_delegated ayrı (D-086) |
| credential | Şifreli sır (D-092) | ciphertext, key_version | tenant_data_key ile şifreli; API, log ve modele asla dönmez |
| import_job | CSV/Excel içe aktarma (M2) | entity_key, file_id, preview, errors, status | Doğrulama ve önizleme olmadan uygulanmaz |

### 2.3 Business modules

| Entity | Amaç | Ana nitelikler | Invariant'lar |
|---|---|---|---|
| party | Karşı taraf firma | name, tax_id, working_status_id, owner_membership_id, owning_node_id | Silme yerine arşiv; vergi numarası mükerrerliği uyarılır |
| relationship_type | İlişki türü (tenant konfigürasyonu) | name, direction, hierarchical | Kodda sabit iş anlamı yok |
| party_relationship | Firmalar arası ilişki | from_party_id, to_party_id, type_id, valid_from, valid_to | Çok seviyeli; `hierarchical` türde döngü yok |
| working_status | Çalışma durumu | name, category (active, passive, ended) | Değişiklik tarihçeli; etiketler tenant'a ait, kategori sabit [Öneri] |
| contact / address | İlgili kişi, adres | party_id, name, email, phone | KVKK kişisel veri sınıfı |
| activity | Not, görüşme, e-posta bağı | party_id, engagement_id, type | — |
| engagement_type | İş dosyası türü | name, default_checklists, expected_document_template, stages | Pack verisidir |
| engagement | İş dosyası | party_id, type_id, period_start, period_end, status, stage, due_date, owner_membership_id, owning_node_id | Durum geçişleri sabit; `closed` salt okunur |
| engagement_member | İş dosyası ekibi | engagement_id, membership_id, engagement_role | Üyelik tek başına izin vermez |
| checklist_template / checklist / checklist_item | Kontrol listesi | template_version, title, done_by, done_at | Örnek, şablon sürümünün kopyasıdır; şablon değişikliği açık dosyaları sessizce değiştirmez |
| task | Görev | engagement_id (ops.), title, assignee_membership_id, due_date, status | Atanan aktif üye olmalı; gecikme `due_date` ve durumdan türetilir |
| document_type | Belge tipi ve çıkarım şeması | name, schema_version, validity_rule, sensitivity | Tenant/pack konfigürasyonu |
| expected_document_template | Türe göre beklenen liste | engagement_type_id, document_type_id, required | — |
| expected_document | İş dosyasında beklenen belge | engagement_id, document_type_id, state (missing, received, not_applicable), due_date, expected_from | `not_applicable` gerekçe ister; `received` en az bir belge sürümü bağlar |
| review | İnceleme kaydı | subject_ref, engagement_id, reviewer, outcome | Tamamlanan inceleme değişmez; yeni inceleme eklenir |
| finding | Bulgu | review_id, severity, description, status, resolution | Silinmez; gerekçeyle kapatılır |
| flag_rule | Risk bayrağı kuralı (tenant konfigürasyonu) | entity_key, condition, level, enabled | Yalnız deklaratif koşul kataloğu; kod ve pilota özgü algoritma yok |
| risk_flag | Risk işareti | target_ref, rule_id (ops.), level, status | Elle veya kuralla; kaldırma gerekçeli |
| report_template / report | Rapor | party_id, engagement_id, period, version, status | Onaylanan rapor değişmez; düzeltme yeni sürüm |
| report_source | Rapor ifadesinin kaynağı | report_id, section_ref, source_type, source_id | Kaynak gösterilemeyen ifade işaretlenir |
| service_invoice | Hizmet faturası (C7) | number, party_id, engagement_id, totals, currency, status | Düzenlendikten sonra değişmez; iptal ters kayıtla |
| collection / collection_allocation | Tahsilat ve eşleme (C7) | party_id, amount, currency, invoice_id | Eşleme toplamı tahsilat ve fatura tutarını aşmaz |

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
- ProposedAction yaşam döngüsü [Öneri]: `proposed → approved | rejected | expired → executing → executed | failed | unknown`. Preview'deki kayıt sürümleri değiştiyse onay geçersizdir, yeni preview üretilir.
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
- Görünürlük kapsamı organizasyon ağacını izler: `organization | department | team | user | agent` (D-050). M2'de (B7) firma ve kullanıcı fact'leri ile hybrid retrieval gelir; firma fact'i `subject_party_id` taşır ve firmayı göremeyen göremez (PoC-7 gecikirse M3'e kayar); diğer kapsamlar sonradan açılır [Öneri].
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
    uuid actor_id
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
- Aşamalar (D-083, roadmap): C3 Microsoft 365 ve IMAP/SMTP; e-belge entegratörü yalnız C7 açılırsa; diğer connector'lar M5.
- Cursor yalnız batch commit edilince ilerler; `(connection, external_id)` ve `(connection, delivery_id)` tekildir.
- E-belge: yazılım satıcısının başkaları adına iletim yapması özel entegratör izni gerektirir; platform lisanslı bir entegratörün API'sine bağlanır (N10 §E). UBL-TR XML deterministik ayrıştırılır (D-052).

### 2.10 Diagram: firmalar, iş dosyası ve görevler

```mermaid
erDiagram
  party ||--o{ party_relationship : "from"
  party ||--o{ party_relationship : "to"
  relationship_type ||--o{ party_relationship : types
  party ||--o{ contact : has
  party ||--o{ engagement : served
  engagement_type ||--o{ engagement : types
  engagement ||--o{ engagement_member : staffed
  engagement ||--o{ task : contains
  engagement ||--o{ checklist : uses
  checklist_template ||--o{ checklist : instantiates
  checklist ||--o{ checklist_item : lists
  engagement {
    uuid party_id
    date period_start
    date period_end
    string status
    date due_date
  }
```

### 2.11 Diagram: belgeler, inceleme ve rapor

```mermaid
erDiagram
  engagement ||--o{ expected_document : expects
  document_type ||--o{ expected_document : types
  expected_document |o--o{ document : fulfilled
  document ||--o{ document_version : versions
  document_version ||--o{ extraction : extracted
  document ||--o{ review : reviewed
  review ||--o{ finding : raises
  flag_rule |o--o{ risk_flag : produces
  engagement ||--o{ risk_flag : flagged
  engagement ||--o{ report : summarized
  report ||--o{ report_source : cites
  expected_document {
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
2. **Kimlik.** İç id değişmez, opak ve global tekildir (UUIDv7 önerisi, N05 §5.2). İnsan okur numara (iş dosyası, rapor, fatura) ayrı alandır: (tenant, legal_entity, tür, seri) bazında. Yasal olarak boşluksuzluk gereken serilerde numara posting anında ve aynı transaction'da verilir [Öneri]. Hangi belgelerde yasal zorunluluk olduğu notlarda doğrulanmadı.
3. **Silme / değişmezlik.** Master data (party, belge tipi) arşivlenir. Kalıcı silme yalnız onaylı purge akışıdır; yasal saklamaya tabi finans verisi purge edilmez (N08 §9d). Kişisel veri silme talebi ile belge saklama yükümlülüğünün kesişimi hukuk sorusudur.
4. **Yaşam döngüsü ve değişmezlik.** Kesinleşen kayıt düzenlenmez. İş dosyası: `draft → active → in_review → closed`; kapalı dosyanın görevleri, beklenen belgeleri, incelemeleri ve bulguları salt okunurdur. Yeniden açma ayrı izinli, gerekçeli ve audit'li bir action'dır; önceki kapanış kaydı korunur [Öneri]. Onaylanan rapor değişmez, yeni sürüm çıkar. Opsiyonel hizmet faturası: `draft → issued → cancelled (reversal)`. Bu kurallar **opsiyonel ayar değildir** ve bayrakla atlanamaz (N08 §6). Tenant'ın `stage` etiketleri bu durumları gevşetemez.

```mermaid
stateDiagram-v2
  [*] --> draft
  draft --> active
  active --> in_review
  in_review --> active : rework
  in_review --> closed
  closed --> active : reopen
```

5. **Belge değişmezliği.** `document_version` ve dosya değişmez; yeni yükleme yeni sürümdür. İncelenen sürüm inceleme kaydında sabitlenir.
6. **Para ve döviz (yalnız C7).** Decimal aritmetik; her tutar para birimiyle saklanır; uygulanan kur, kaynağı ve tarihi belgede dondurulur. Yuvarlama ve vergi adlandırılmış domain fonksiyonlarıdır (D-014); JSON'da tutar string taşınır (N08 §9b).
7. **Dönem.** İş dosyasının dönemi açık tarih aralığıdır (`period_start`, `period_end`); takvim ayı/yılı varsayılmaz [Öneri].
8. **Çok şirket / şube.** İş dosyası ve fatura `legal_entity_id` taşır. Şirket/şube kısıtı rol atamasının alt ağaca bağlanmasıyla sağlanır (§5). Party tenant genelinde ortaktır [Öneri, §8].
9. **Tarihçe.** Vergi kimliği, unvan, çalışma durumu, firma ilişkisi gibi alanlarda geçerlilik aralıklı tarihçe; belgeler o anki değerin snapshot'ını taşır [Öneri].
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
| Yaşam döngüsü ve değişmezlik, para, numaralama | View, filtre, kolon seti, form düzeni |
| Core entity'ler (party, engagement, task, document, finding) | Aşama, etiket, neden kodu |
| Domain action/query ve invariant'lar | Dashboard, rapor ve çıktı şablonu |
| Yetki kataloğu, AI action tanımları | Rol preset'i, pack, ajan şablonu |

Metadata bir çekirdek invariant'ını gevşetemez; tenant kodu, ham SQL, `eval` yoktur (D-003); "custom object" V1'de yoktur (N08 §9a).

### 4.2 Module manifest (D-047)

`id, version, platformRange, dependsOn, integratesWith, entities (extensible, izinli alan tipleri, veri sınıfı), links, queries, actions, events (sürümlü), permissions, rolePresets, settingsSchema, uiContributions, automationTriggers, migrations, lifecycle (onEnable, onDisable, exportTenantData)` (N08 §9c).

Her action (sınıf, geri alınabilirlik ve dış etki manifestte sabittir; onay kademesi değildir, D-053): stable id + sürüm, açıklama, input/output şeması (tenant özel alanları runtime'da eklenir), gereken izin, etki sınıfı `READ | SEARCH | WRITE | DESTRUCTIVE`, `preview()`, preconditions, idempotency, telafi/geri alma (`reversible`), dış etki (`egress`), yüksek riskli alan işareti, audit. Onay kademesi tenant politikasında hesaplanır (§2.6). Değişmezlik taşıyan kayıtlar (kapalı iş dosyası, onaylı rapor, düzenlenmiş fatura) için generic update/delete üretilmez.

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

**Pack değiştirme garantileri:** kayıt, kolon veya veri silmez; alan tipini değiştirmez; tenant düzenlemesini sessizce ezmez; kapalı iş dosyasına, onaylı rapora, kullanılan numara serisine dokunmaz; açık dosyaların kontrol listesini ve beklenen belge listesini onaysız değiştirmez; atanmış rolü kaldırmaz, yetkiyi sessizce genişletmez; dışa etkili automation'ı onaysız açmaz; eski pack'in alanlarını yok etmez (N08 §9c).

**Pack v0 "profesyonel hizmetler" — örnek içerik** [Öneri]. Genel örneklerdir; pilot şirketten alınmamıştır ve keşifle değişecektir.

| İçerik | Örnek |
|---|---|
| Roller | Ortak/yönetici, uzman/denetçi, asistan, organization admin, müşteri firma kullanıcısı (C4) |
| İş dosyası türleri | Dönemsel hizmet, yıllık inceleme, tek seferlik danışmanlık projesi |
| Kontrol listesi şablonları | Dosya açılışı, dönem kapanışı, teslim öncesi kalite kontrolü |
| İlişki türleri | Ana firma–bağlı firma, ortaklık, aracı/temsilci |
| Belge tipi → şema alanları | Hizmet sözleşmesi (taraflar, başlangıç, bitiş) · Yetki belgesi (yetkili, geçerlilik sonu) · Şirket tescil belgesi (unvan, vergi no, tarih) · Dönem mali tablosu (dönem, para birimi, toplamlar) |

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
- **Koşullar** (kodda küçük katalog): `status_in`, `amount_lte` (C7); [Öneri] `engagement_member` (iş dosyası ekibindekiler görür; dosya ekibi organizasyon ekibinden farklı olabilir).
- Görev, belge, inceleme ve rapor görünürlüğü bağlı oldukları iş dosyasından türer; atanan kullanıcı kendi görevini görür [Öneri]. Sahipliği olmayan ortak veride (belge tipi, şablon) yalnız `organization` anlamlıdır; her entity manifestte desteklediği kapsamları ilan eder [Öneri]. Beyansız entity CI'da hata verir (N12 dersi).
- **Karar sırası:** tenant → entitlement ve modül enabled → permission → atama alt ağacı → scope + condition → alan hassasiyeti. Aynı filtre liste, export, aggregate, arama ve vektör sorgusunda kullanılır. Karar nedeni (`explain`) döner; "neden erişebiliyor" ekranı bunu gösterir.
- **Dış kullanıcı (C4).** Müşteri firmanın kullanıcısı: `membership.type = external`, varsayılan sıfır kapsam. `external_access` ile yalnız o firmanın iş dosyalarını, beklenen belge listesini ve kendi yüklemelerini görür, belge yükler [Öneri]; inceleme, bulgu, risk işareti, iç görev ve hafıza görünmez. İç roller atanamaz; yüklediği içerik güvenilmeyendir (taint). Bağlı firmaları kapsayıp kapsamadığı açık sorudur (N05 §4.5).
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
| Mevcut iç sisteme özgü analiz araçları ve denetim algoritmaları (D-107) | Yok; platform sözleşmesi genel modül ve konfigürasyondur |
| Catalog, Inventory, Sales, Procurement (ikinci pack, M6) | Module manifest, links, `party` ortak; yeni modüller aynı registry, izin, audit ve değişmezlik kurallarını kullanır |
| Genel muhasebe defteri, resmi muhasebe (D-085) | Opsiyonel faturada event'ler ve muhasebeci dışa aktarımı |
| Zaman çizelgesi (timesheet), saatlik ücretlendirme, kapasite planlama | engagement ve task üzerine ayrı modül (keşifte sorulacak) |
| Bordro, İK | membership'ten ayrı person/employee modülü; position hazır |
| Marketing, sosyal medya (D-084) | party + activity + connector |
| Custom object, Module Builder (D-074) | entity_definition soyutlaması |
| Workflow Builder, Agent Studio (M5) | action registry + agent_definition konfigürasyon |
| Knowledge graph (D-051) | memory_fact'te opsiyonel subject/predicate/object |
| ReBAC motoru (D-060) | resource_share tuple biçiminde |
| Abonelik faturalama (M4) | entitlement + usage_record |

## 8. Açık modelleme soruları

1. Firmalar arası ilişki türleri ve çok seviyeli yapı gerçekte nasıl kullanılıyor; bir firmaya verilen erişim bağlı firmaları kapsar mı?
2. Party legal entity'ler arasında ortak mı, bazıları şirkete özel mi?
3. "İş dosyası" tek dönemli mi; dönemler arası devreden görev ve eksik belge nasıl taşınır?
4. İş dosyası durumları (`draft, active, in_review, closed`) yeterli mi; yeniden açma gerekli mi?
5. Reddedilen belge `missing` durumuna mı döner, ayrı bir durum mu gerekir?
6. Bir firma, tenant'ın kendi tüzel kişisiyle mi yoksa bir müşterisinin müşterisi olarak mı modellenmeli (aracılı ticaret gibi iki taraflı rollerde)? İlişki türü yeterli mi?
7. Sahiplik değişince eski kayıtların owning_node damgası taşınır mı?
8. Audit hash zinciri V1'de gerekli mi? Audit saklama süresinin asgarisi ne (O-15)?
9. app_user tenant dışı olduğundan giriş öncesi sorgular hangi DB rolüyle yapılır (M1 kabul kapısında yanıtlanır)?
10. Hangi action'lar sağlayıcının "yüksek riskli alan" tanımına girer (D-053)?
11. C7 açılırsa hangi belge serilerinde boşluksuz numara yasal zorunluluktur?

## 9. Açık çelişkiler

1. D-083 e-belge entegratörünü, D-085 muhasebeci dışa aktarımını M3'e koyar; yol haritasında ikisi de pilot ihtiyacına bağlı opsiyonel C7'dedir (bu dosya yol haritasını izler).
2. Yol haritası B7 rapor taslağını hafızayla birlikte PoC-7'ye bağlar; M2 demo senaryosu ise rapor taslağını gerektirir.
3. O-05 önerisi "özel kurulum M3'te prova" der; yol haritası özel kurulumu pilot sonrasına erteler.
