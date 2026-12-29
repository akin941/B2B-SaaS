# Security Architecture — AI Business OS

Durum: Proposed — Phase 0, 2026-12-22

**Özet.** Bu doküman, [DECISION_REVIEW](../architecture/DECISION_REVIEW.md) içindeki güvenlik, yetkilendirme, tenancy ve AI kararlarını (D-0xx) ayrıntılandırır. Temel yaklaşım: güvenlik sınırı modelin dışındadır; her veri erişimi ve her eylem backend'de yetkilendirilir; tenant izolasyonu her bileşende ayrı mekanizma ve ayrı testle kanıtlanır; PostgreSQL RLS ikinci savunma hattıdır. Hiçbir mekanizma henüz uygulanmadı veya test edilmedi.

- Kanıt notları `N01`…`N16` olarak anılır ve `../research/notes/` altındadır. `[UNVERIFIED]` etiketi notta olduğu gibi korunur. Mevcut iç sistem incelemesi (N12) herkese açık depoda tutulmaz.
- "(öneri)" işaretli maddeler bu dokümanın önerisidir; kanonik kararlarda ayrıca yazmaz.
- İlk dikey profesyonel hizmet şirketleridir; pilot, sahibin kendi şirketidir (D-107). Ekip tek insan geliştirici ve ajanlardır (D-108). Örnekler sektörden bağımsız çekirdek adlarını kullanır (D-110): firma (`Account`) ve türlü ilişkiler, kişi (`Contact`), proje (`Project`) ve görev (`Task`), belge (`Document`), belge talebi listesi, genel inceleme ve onay. Sektör dili yalnız pack etiketidir.
- Bu doküman hukuki görüş değildir.

## 1. Güvenlik prensipleri

1. **Hiçbir LLM prompt'u bir enforcement mekanizması değildir.** Sistem talimatı davranışı yönlendirebilir, hiçbir şeyi engellemez. Engelleyen yalnız koddur: politika motoru, veritabanı kısıtı, ağ kuralı (D-091).
2. **Model güvenilmeyen bir istemcidir.** Modelin ürettiği tool argümanı, sorgu, metin ve "onaylandı" iddiası, internetten gelen istek gibi doğrulanır.
3. **AI, kullanıcıdan geniş yetkili olamaz** (D-063).
4. **Fail closed.** Tenant context yoksa sıfır satır; anahtar yoksa sistem başlamaz; politika beyanı yoksa build kırılır.
5. **Tek politika motoru, tek action/query registry** (D-013, D-060). UI, API, job, workflow ve AI aynı kapıdan geçer. Güvenlik kuralları hiçbir agent runtime'ına bağlı değildir ([RUNTIME_BOUNDARIES](../ai/RUNTIME_BOUNDARIES.md)).
6. **Defense in depth.** Tek bir katmanın hatası sızıntıya dönüşmemeli; her katman diğerleri kapalıyken de test edilir.
7. **Her kapının pozitif ve negatif kontrolü vardır.** Gerçek ihlalde kırmızı, temiz girdide yeşil olduğu ölçülmemiş kapı kurulmuş sayılmaz (N12).

### 1.1 Değiştirilemez platform sınırları ve tenant politikası

| | (a) IMMUTABLE platform sınırı | (b) Tenant-configurable iş politikası |
|---|---|---|
| Kim değiştirir | Yalnız platform kodu ve release süreci | Yetkili tenant admin |
| Prompt, pack, workflow değiştirebilir mi | Hayır | Pack önerir; tenant onayıyla uygulanır (D-070, D-072) |
| Kapsam | Tenant isolation; authentication; secret handling; audit bütünlüğü; egress kontrolleri; platform düzeyi action limitleri; taint kuralları; AI'ın yapamayacağı eylem listesi; yüksek riskli alanlarda insan onayı ve AI beyanı; break-glass kuralları | Roller, data scope'lar, onay kuralları ve eşikleri, ajan bütçeleri, autonomy tier'ları, saklama süreleri (platform alt ve üst sınırı içinde), izinli sağlayıcı ve bölge |
| Yön | Sabit taban | Tabanın içinde daraltır veya genişletir; tabanı **aşamaz** |

**Platform düzeyi action limitleri (öneri, V1):** AI ve ajanlar kullanıcı, rol ve izin değiştiremez; secret okuyamaz; audit kaydına dokunamaz; politika motorunun kendi ayarını değiştiremez; `DESTRUCTIVE` sınıfı action'ı insan onayı olmadan yürütemez; allowlist dışı host'a veri gönderemez. Tenant admin bu listeyi gevşetemez.

**Yüksek riskli alanlar (platform sınırı, D-053).** Sağlayıcı kullanım politikası, kişilerin finansı, geçimi, istihdamı ve hukuki hakları gibi alanlarda **nitelikli insan onayı** ve **AI kullanımının açıklanmasını** şart koşar ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §4.5). Bu alanlara giren action'larda onayı tenant, prompt, pack veya workflow **kapatamaz**. Hangi iş action'larının kapsama girdiği `[UNVERIFIED]` (DECISION_REVIEW Ek B); netleşene kadar şüpheli action kapsamda sayılır ve manifest'te işaretlenir (öneri).

**Autonomy tier'ları** (D-053): taslak → satır içi onay → geri alınabilir otomasyon → bütçeli otonom. Action sınıfı (D-047) modülün ilan ettiği sabit özelliktir; tier tenant politikasıdır. Politika motoru gereken onayı sınıf, geri alınabilirlik, dış etki, tutar ve taint bilgisinden hesaplar. Connector üzerinden dış sisteme yazma varsayılan olarak onaylıdır; tenant belirli action'lar için gevşetebilir, fakat bu gevşetme platform sınırlarını ve taint kurallarını aşmaz.

## 2. Kimlik modeli

| Principal | Kapsam | Tipik yetki | Not |
|---|---|---|---|
| Platform super admin | Platform | Tenant yaşam döngüsü, plan, entitlement, sağlık | Varsayılan olarak tenant verisini **göremez** (D-064) |
| Organization owner / admin | Tek tenant | Kullanıcı, rol, ajan, entegrasyon, politika | Kendine ait olmayan capability'yi ajana veremez (öneri) |
| Department manager | Organizasyon ağacında departman alt ağacı | Ekibinin kayıtları, onaylar | Departman ağaçta bir düğümdür, ayrı yetki ekseni değil |
| Employee | Tek tenant | Rolünün izin verdiği action'lar | |
| External collaborator (müşteri firmanın kullanıcısı) | Yalnız bağlı olduğu firmanın (`Account`) belge talepleri | İstenen belgeleri görür, belge yükler | Ayrı membership ve kapsam türü (D-060, §3.7) |
| AI agent (delegated) | Kullanıcı ∩ ajan | Daima kullanıcının altında | Kimlik: ajan **ve** adına davranılan kullanıcı |
| AI agent / service identity (autonomous) | Açıkça atanan grant'lar | Wildcard yok | Sorumlu insan sahibi zorunlu |

**Authentication port arkasındadır** (D-026). Sözleşme yalnız "bu kişi kim" sorusunu cevaplar: `(issuer, subject) → user_id`. Organizasyon, membership, rol, departman ve ajan kimliği bizim tablolarımızdadır. Karar: **Better Auth port arkasında sarmalanır**, yedek Keycloak; seçim M1'in başında kısa bir denemeyle doğrulanır (M1 işidir, ayrı PoC kapısı değil). Advisory geçmişi denemeden önce incelenmeli; sık güvenlik sürümü yayımladığı için acil yama kanalı gerekir ([BUILD_VS_ADOPT](../architecture/BUILD_VS_ADOPT.md) §5), ([N05](../research/notes/05-authz-tenancy-supabase.md)).

**Sessions (öneri).** Sunucu tarafında iptal edilebilir session; cookie `HttpOnly`, `Secure`, `SameSite`; CSRF koruması; MFA desteği ve platform rolleri için zorunlu MFA; rol ve izin JWT'ye gömülmez, her istekte çözülür (stale claim önlemi). Kullanıcı pasifleşince session'ları, delegated connection'ları ve bekleyen ajan run'ları iptal edilir.

**SSO / SCIM sonraya bırakılır.** Port OIDC odaklı tasarlanır; SAML ve SCIM, enterprise müşteri ihtiyacıyla eklenir.

**Makine kimliği.** Auth sağlayıcısından bağımsız kendi tablomuz ve kısa ömürlü token: `tenant_id`, `actor` (ajan), `subject` (kullanıcı, varsa), `session_id`. RFC 8693 `act` claim'i referanstır `[UNVERIFIED — metin okunmadı, N05]`.

## 3. Authorization mimarisi

### 3.1 Model (D-060)

```
permission  = module.resource.action          (kodda registry; deploy ile senkron)
role        = { grant }                       sistem rolleri + tenant custom rolleri
grant       = (permission, scope, condition?)
scope       = own | team | department | organization
condition   = kodda tanımlı, parametreli küçük katalog (ör. amount_lte, status_in)
org_tree    = tüzel kişi → şube → departman → ekip        (tenant başına tek ağaç)
assignment  = (user, role, org_node?)                     org_node verilirse rol o alt ağaca bağlanır
```

- **Tek organizasyon ağacı** (D-060): şirket veya şube kısıtı, rol atamasının bir alt ağaca bağlanmasıyla sağlanır; ikinci bir mekanizma yoktur. Departman ve ekip ağacın düğümleridir, ayrı yetki ekseni değildir.
- Uygulama biçimi (öneri): etkin küme = grant scope'u ∩ atamanın alt ağacı; kayıtlar ait oldukları ağaç düğümünü taşır; `organization` scope'u alt ağaca bağlı atamada o alt ağaçla sınırlıdır. Bu filtre `scopeFilter` içindedir; RLS yalnız tenant sınırını uygular.

- **Motor: CASL, kendi politika portumuzun arkasında** (D-060, [N15](../research/notes/15-build-vs-adopt.md)). Organizasyon ağacı, kapsam çözümü, sorgu koşuluna çeviri ve explain fonksiyonu bizde kalır. CASL tipleri domain koduna sızmaz; koşul operatörleri kapalı bir alt kümeyle sınırlanır ve tek kayıt kararı ile liste filtresinin eşdeğerliği property test'le kanıtlanır (T5).
- V1'de yalnız **allow** (additive union); deny kuralı yok (N05 önerisi).
- OpenFGA ve ayrı authz servisi: **Defer** (D-060). Yeniden değerlendirme tetikleyicisi: kayıt bazında ad-hoc paylaşımın ana özellik olması, external collaborator grafının SQL ile yönetilememesi.
- Superuser bypass'ı tenant verisine uygulanmaz; acil erişim §9.3 akışındadır.

### 3.2 Enforcement noktaları (D-062)

| Sıra | Nokta | Sorumluluk | Kaçak halinde yakalayan |
|---|---|---|---|
| 1 | API guard / tool gate | Authentication, tenant çözümü, route veya tool manifest'inde zorunlu `permission` | Manifest'siz route build'i kırar |
| 2 | Domain service | `authorize(principal, action, resource)`; kayıt düzeyi karar; HTTP, job ve AI aynı servis | Servis testleri |
| 3 | Query filter | `scopeFilter(principal, permission)`; list, export, aggregate, search, vector aynı fonksiyon | İki-tenant ve scope testleri |
| 4 | PostgreSQL RLS | **Yalnız tenant sınırı**; own/team/department mantığı RLS'e taşınmaz | Katalog kapısı |

```mermaid
flowchart TD
    A["Request (UI, API, job, AI tool)"] --> B["1. API guard / tool gate: identity, tenant, permission"]
    B -->|"deny"| X["Uniform deny + audit"]
    B --> C["2. Domain service: authorize(principal, action, resource)"]
    C -->|"deny"| X
    C --> D["Policy engine: role, scope, condition, delegation"]
    D --> E["3. Repository: scopeFilter applied"]
    E --> F["Transaction: SET LOCAL tenant and actor"]
    F --> G["4. PostgreSQL RLS (tenant boundary)"]
    G --> H["Result, field-level redaction"]
    H --> I["Audit and usage records"]
```

### 3.3 "Bu subject buna neden erişebiliyor?" (explain)

`check()` yalnız boolean değil karar izi döndürür: eşleşen rol ve grant, atamanın bağlı olduğu alt ağaç, scope ve condition değerlendirmesi, delegation kesişimi, kayıt paylaşımı, red sebebi. Admin ekranı ve API aynı fonksiyonu kullanır; ikinci bir "açıklama mantığı" yazılmaz. Açıklama, soran kişinin görmediği kaydın içeriğini sızdırmaz. Mevcut iç sistemdeki en pahalı ders, bu sorunun tek cevap yerinin olmamasıydı (N12).

### 3.4 Permission catalogue

Uygulaması: [PERMISSION_CATALOGUE](PERMISSION_CATALOGUE.md).

- Kaynak tektir: module manifest (D-047). Deploy sırasında veritabanına senkronlanır; elle seed komutu yoktur.
- Silinen veya yeniden adlandırılan permission açık migration ister; senkron sessizce yetki genişletmez.
- Pack uygulaması yetki genişletiyorsa dry-run'da ayrı listelenir ve onay ister (D-070).

### 3.5 Delegation ve ajan kimlikleri (D-063)

- Delegated: `effective = can(user) ∧ can(agent)`; iki ayrı `can()` ve iki ayrı query filter `AND`'lenir.
- Autonomous: yalnız ajana açıkça atanmış grant'lar.
- Yetki her tool call'da yeniden hesaplanır; run başlangıcında snapshot alınıp saklanmaz. Onay bekleyen işte yürütme anında tekrar kontrol edilir.
- Tool argümanında `tenant_id`, `user_id`, `actor` veya `connection_id` **bulunmaz**; sunucu context'ten ekler.
- Audit her eylemde hem actor hem on-behalf-of yazar.

### 3.6 Field-level sensitivity (öneri)

Module manifest her alana sınıf verir: `normal`, `sensitive` (ör. ücret, maliyet, banka bilgisi), `secret` (hiçbir API veya model döndürmez). `sensitive` alan ayrı permission ister; redaction tek serialization noktasında yapılır ve filtreleme, sıralama, aggregate ile export için de geçerlidir (yoksa değer dolaylı sızar).

### 3.7 Dış paydaş: müşteri firmanın kullanıcısı (M3, artım C4)

Tenant, bir müşteri firmasının çalışanına belge yükletir. Bu kullanıcı **aynı tenant'ın içindedir**; **RLS'in tenant koşulu onu diğer firmalardan ayırmaz**. D-060 bunun için ayrı bir kapsam türü tanımlar: yalnız bağlı olduğu firmanın kayıtları; politika motoru ve sorgu filtresi sağlar ve kendi sızıntı testi vardır. Aşağıdaki ayrıntılar öneridir.

| Konu | Kural |
|---|---|
| Kimlik | Yalnız davetle; self-servis kayıt yok; davet süreli ve iptal edilebilir |
| Kapsam | Kullanıcı bir `Account`'a bağlıdır. İlişkili firmalardan **miras yok**: ilişki türü ne olursa olsun başka firmanın kaydı görünmez |
| İzin | Kendi firmasının belge talepleri ve durumları; belge yükleme; kendi firmasının yüklediklerini görme |
| Görünmeyen | Projeler ve görevler, inceleme notları ve sonuçları, pack'in özel alan ve etiketleri, diğer firmalar (adları ve sayıları dahil), tenant kullanıcı listesi, audit, raporlar |
| AI | V1'de dış kullanıcıya asistan açılmaz. Yüklenen belge untrusted'dır; onu okuyan her run tainted olur |
| Yükleme | §10 kontrolleri, boyut ve hız limiti; dosya yalnız o firmaya ait açık bir belge talebine bağlanır |

Enforcement noktaları (§3.2 ile aynı sıra):

1. **API guard:** dış kullanıcı yalnız ayrı ve açıkça işaretlenmiş route'lara erişir; işaretsiz route varsayılan kapalıdır.
2. **Domain service:** `authorize` belge talebinin firmasını kullanıcının bağlı olduğu `Account` ile karşılaştırır; projeye bağlı talepte firma proje üzerinden çözülür.
3. **Query filter:** `scopeFilter` bağlı firma koşulunu ekler; liste, arama, sayım, indirme ve bildirim aynı fonksiyonu kullanır.
4. **RLS:** tenant sınırı. İstenirse dış kullanıcının eriştiği tablolara ek **restrictive** policy (N05 önerisi; karar değil).

**Leak testi (T9).** Bir tenant'ta iki müşteri firma (F1, F2), F1 ile ilişkili üçüncü bir firma ve ikinci bir tenant tohumlanır. F1 kullanıcısıyla, manifest'ten üretilen her route için F2'nin, ilişkili firmanın ve diğer tenant'ın kimlikleri denenir (path, query, body, dosya indirme, ön imzalı URL, sayım, hata mesajı): yanıt 404/403, F2 canary'si hiçbir yerde yok, veri değişmemiş. İşaretsiz her route F1 kullanıcısını reddeder. Pozitif kontrol: firma filtresi kaldırılınca test kırmızı. Negatif kontrol: F1 kendi belge taleplerini görür ve yükler. Üyelik iptalinden sonra erişim ve bekleyen yükleme bağlantısı reddedilir.

## 4. Tenant isolation

Model: paylaşılan şema, her tenant tablosunda `tenant_id NOT NULL`, FORCE RLS (D-061). Özel kurulum aynı şema, tek tenant; RLS açık kalır (D-002).

### 4.1 PostgreSQL ayrıntıları ([N05](../research/notes/05-authz-tenancy-supabase.md))

- Roller: `app_owner` (tablo sahibi, yalnız migration); `app_runtime` (`NOSUPERUSER NOBYPASSRLS`, hiçbir tablonun sahibi değil, `TRUNCATE` yok); `app_auth` (yalnız tenant seçilmeden önce: kişi araması ve tek bir kişinin üyelikleri; ayrı pool, ayrı secret, [ADR-0025](../decisions/adr/0025-pre-login-database-role.md)); `app_queue` (yalnız iş kütüphanesi: `pgboss` şeması dışında hiçbir yetkisi yok, handler'lar bu rolle çalışmaz; ayrı pool, `app_runtime`'ınki gibi korunan ayrı secret: ele geçiren işlerdeki kimlikleri okur, kimliği bir işte geçen her tenant'ta her tüketiciyi başlatır ve bütün işleri siler, çünkü worker yalnız doğru olmayan iddiaları reddeder; [packages/events](../../packages/events/README.md)); gerekirse `app_platform` (cross-tenant iş; ayrı pool, ayrı secret, her kullanım audit'li).
- Her tenant tablosunda `ENABLE` **ve** `FORCE ROW LEVEL SECURITY`; policy'de `USING` ve `WITH CHECK`; ayar yoksa `NULL` → eşleşme yok.
- Context yalnız transaction kapsamlıdır: `SET LOCAL` veya `set_config(..., true)`. Session düzeyi `SET` yasaktır (pooled connection'da sonraki istemciye taşınır).
- Tek giriş kapısı `withTenantTx(ctx, fn)`; ham pool export edilmez.
- Startup assertion: runtime rolü superuser, `BYPASSRLS` veya table owner ise uygulama açılmaz.
- **Pooler uyarısı:** transaction mode'da session `SET`, `LISTEN`, session advisory lock desteklenmez. `SET LOCAL`'ın güvenli olduğu çıkarımdır ve **gerçek pooling moduyla testle kanıtlanmalıdır** `[UNVERIFIED]`. pg-boss core yolunun transaction pooler uyumu da doğrulanmadı; V1'de worker'lar session/doğrudan bağlansın. Kanıt M1'in tenant izolasyonu işinde üretilir ([N04](../research/notes/04-durable-execution-and-jobs.md)).
- View'lar `security_invoker = true`; `SECURITY DEFINER` açık allowlist ve sabit `search_path`; materialized view tenant filtresiz okunmaz; unique ve FK'ler `tenant_id` içerir (unique/FK kontrolleri RLS'i atlar).
- Migration ve backup: `FORCE` altında owner da policy'ye tabidir; data migration ve yedek rolü ayrıca tasarlanır (`row_security=off` ile eksik yedek yerine hata alınır).
- PostgreSQL RLS'in kendi CVE'leri oldu; minor sürüm yaması takip edilir.

**RLS neden injected SQL'e karşı korumaz:** policy bir oturum değişkenine bakar. Ham SQL çalıştırabilen saldırgan (injection veya ham SQL tool'u) aynı bağlantıda `set_config` ile tenant değerini değiştirebilir. Bu yüzden: parametreli sorgu zorunlu, dinamik identifier allowlist'li, LLM'e ham SQL yok (D-046), RLS ikinci hat (D-062).

### 4.2 Bileşen bazında izolasyon

| Bileşen | İzolasyon mekanizması | Failure mode | Kanıtlayan otomatik test |
|---|---|---|---|
| Database | `tenant_id` + FORCE RLS + query filter + composite FK | RLS'siz yeni tablo; bypass rolüyle bağlantı; session `SET` | Katalog kapısı; A context'iyle B satırında SELECT/UPDATE/DELETE = 0, INSERT reddi, context'siz 0, A kendi satırını görür |
| Object storage | Sunucu üretimli `tenants/{tenantId}/…` key; her işlemde DB ownership kontrolü; kısa TTL presigned URL | Key tahmini, path traversal, süresi dolmamış URL paylaşımı | Forged key, traversal, başka tenant object id, süresi dolmuş URL |
| Files (metadata, preview, dönüşüm) | Dosya yetkisi bağlı kayıttan türer; geçici dizin iş başına ayrı | Preview veya thumbnail ucu kontrolü atlar; geçici dosya paylaşılır | Her dosya route'unda iki-tenant matrisi; iş sonrası dizin boş |
| Vector embeddings | `tenant_id` + RLS **ve** kaynak kaydın permission filtresi retrieval anında | Paylaşılan ANN index'te recall kaybı; izin değişimi embedding'e yansımaz | B canary'si A sonuçlarında yok; izin kaldırılınca sonuç kaybolur; recall tenant başına ölçülür |
| Memory | Tenant + organizasyon ağacı görünürlüğü (organizasyon, departman, ekip, kullanıcı, ajan; D-050) + provenance | Kullanıcılar arası sızma; delegated mailbox bilgisi ortak hafızaya girer | İki kullanıcı ve iki tenant retrieval testi; silme cascade testi |
| Caches | Key = `tenant:scope:permission-version:…`; önce authorize | Key çakışması; yetki iptali sonrası eski sonuç; tenant'lar arası semantic cache | Aynı sorgu iki tenant; revoke sonrası miss |
| Background jobs | Zarfta zorunlu tenant + actor; consumer context'i yeniden kurar ve yetkiyi yeniden kontrol eder. Olaylar iş verisiyle aynı transaction'da pg-boss transaction bağdaştırıcısı ve publish/subscribe ile yazılır (ayrı outbox yok, D-011); tüketici yinelemeye karşı korumalıdır | Payload'a güven; eski yetkiyle yürütme; context'siz job | Forged payload; tenant'sız job reddi; revoke sonrası job red; exception sonrası context temiz |
| Agent sessions / runs | (tenant, agent, user) anahtarlı; run journal RLS altında | Run id tahmini; tool sonucu başka oturuma taşınır | Başka tenant run id ile resume, cancel, approve → 404 |
| Logs | Tenant + actor etiketi; kaynakta redaction; içerik loglanmaz | Hata mesajında veri, secret veya prompt | Canary grep; bilinen secret desenleri için test |
| Traces | Aynı redaction instrumentation katmanında veya OTel Collector'da | Üçüncü taraf `gen_ai.*` attribute'ları maskelemeyi atlar ([N07](../research/notes/07-observability-evals-document-parsing.md)) | Export edilen span'lerde canary yok |
| Search indexes | Aynı `scopeFilter`; harici motor gelirse tenant filtreli token/index | Filtre yalnız UI'da; snippet sızıntısı | A araması B canary'sini döndürmez; sayım ve facet dahil |
| Integration credentials | Ayrı tablo; envelope encryption, AAD = tenant_id + connection_id | Token log'a/modele gider; connection başka tenant'a bağlanır | Ciphertext başka tenant context'inde çözülemez; API yanıtlarında token yok |
| Generated reports / exports | İsteyen principal'ın scope'uyla üretilir; dosya sahibine bağlı; süreli | Arka planda sistem yetkisiyle üretim; aggregate sızıntısı | Export içeriği scope ile karşılaştırılır; başka kullanıcı indiremez |
| LLM provider calls | Tenant politikasıyla sağlayıcı/bölge/anahtar seçimi; bir istekte tek tenant context'i; BYOK'tan platform anahtarına sessiz fallback yok | Yanlış anahtar veya bölge; karışık batch; provider tarafında paylaşılan dosya alanı | Gateway contract testi: tenant → (sağlayıcı, anahtar, bölge); giden istekte yabancı canary yok |

Realtime/SSE ve bildirimler (öneri): kanal yetkisi sunucuda; iptalde bağlantı kesilir; e-posta alıcısının yetkisi gönderim anında kontrol edilir.

## 5. Otomatik cross-tenant leak test stratejisi

İki hat **ayrı** sınanır: RLS kapalıyken app filtreleri; app filtresi olmadan RLS. Aksi halde biri diğerinin hatasını gizler (N05).

| # | Katman | İçerik | Pozitif kontrol (kırmızı olmalı) | Negatif kontrol (yeşil olmalı) |
|---|---|---|---|---|
| T1 | Katalog CI kapısı (gerçek migration'lanmış DB) | Allowlist dışı her tablo: `tenant_id NOT NULL`, `relrowsecurity`, `relforcerowsecurity`, policy `USING`/`WITH CHECK`, `tenant_id` ile başlayan index, composite FK; view ve `SECURITY DEFINER` kuralları; runtime rol öznitelikleri | Policy'siz sahte tablo eklenir | Mevcut şema temiz geçer |
| T2 | Policy davranış testleri | Tablo listesi katalogdan üretilir | Policy `true` yapılır | A kendi satırını görür (boş tablo yalancı yeşili önlenir) |
| T3 | Route testleri (manifest'ten üretilir) | Her route: A token'ı + B id'leri (path, query, body, nested, bulk, export) → 404/403, yanıtta B verisi yok, B değişmemiş | Scope filtresi kaldırılmış test route'u | A'nın kendi kaydı 200 |
| T4 | AI tool testleri (registry'den üretilir) | Aynı matris + `user ∩ agent` tablosu; LLM mock'lanır, tool forged argümanla doğrudan çağrılır | Gate'i atlayan test tool'u | Yetkili çağrı sonuç döndürür |
| T5 | Forged-identifier fuzzing | Rastgele ve çapraz tenant UUID, header, claim, cursor; property: `filter(list) == {x \| can(x)}` | Bilinçli bozuk filtre | Rastgele geçerli scope'larda eşitlik |
| T6 | Canary | B'de benzersiz marker (kayıt, dosya, embedding, cache, memory); A'nın yanıt, export, AI cevabı, log ve trace'lerinde aranır | Marker A'ya kasıtlı kopyalanır | Temiz koşumda sıfır bulgu |
| T7 | Storage, cache, job, pool | Traversal, presigned süre, key çakışması, forged payload, transaction-mode pooler ile connection reuse | Session `SET` kullanan sahte yol | Normal akış çalışır |
| T8 | Mutation (kapıyı test eden test) | Bir tabloda RLS kapatılır, bir route guard'ı kaldırılır, redaction devre dışı bırakılır; ilgili suite **kırmızı** olmalı | Suite yeşil kalırsa CI başarısız | Mutation geri alınınca yeşil |
| T9 | Dış paydaş leak testi (aynı tenant, iki müşteri firma; §3.7) | F1 kullanıcısı her route'ta F2, ilişkili firma ve diğer tenant kimliklerini dener; dosya ve ön imzalı URL dahil | Firma filtresi kaldırılır | F1 kendi belge taleplerini görür ve yükler |

> **Not (2026-12-24, T3):** kimlik path'te veya body'deyse beklenen cevap 404/403'tür. Bir `GET`'in **query** parametresindeki yabancı kimlik (liste filtresi) 200 de alabilir; koşulu, cevabın hiç olmayan bir kimliğin cevabıyla aynı olması ve B'ye ait hiçbir şey taşımamasıdır. Ayrıntı: [sızıntı kapısı README](../../packages/testing/src/leak-gate/README.md#route-kapısı-t3-t6-t8).

Kurallar: fixture'ı olmayan route veya tool CI'ı kırar; yeni tablo export/purge registry'sine eklenmezse CI kırılır; yetki, tenant izolasyonu ve yinelenen işlem eval'lerinde eşik %100 (D-056). Production'da sentetik canary tenant ve periyodik probe (öneri).

> **Not:** export/purge registry'si ve onun CI kontrolü export işiyle birlikte gelir (C6). O zamana kadar katalog sızıntı kapısı (T1) bunu denetlemez.

## 6. AI'a özgü güvenlik

### 6.0 ToolExecutor ve runtime tarafsızlığı (D-040)

Agent runtime **önceden seçilmemiştir**; dört adaylı PoC-1 karar verir. Güvenlik kuralları seçimden bağımsızdır: **her tool call bizim `ToolExecutor`'ımızdan geçer** (yetki, politika, taint, onay, idempotency, audit). Runtime bir aracı çağırabilir, karar veremez. İş verisine başka yol yoktur; doğruluk kaynağı bizim veritabanımızdır ([RUNTIME_BOUNDARIES](../ai/RUNTIME_BOUNDARIES.md)).

Harici bir runtime kullanılırsa (Claude Agent SDK alt süreci) ek kontroller zorunludur:

| Kontrol | Kural | Kanıtlayan test |
|---|---|---|
| Yerleşik araçlar | Dosya, kabuk ve web araçları kapalı; yalnız bizim araçlarımız süreç içi MCP sunucusu olarak sunulur | Yerleşik araç çağrısı denemesi reddedilir |
| Ayar kaynakları | Hiçbir settings source, proje/kullanıcı kural dosyası veya auto memory yüklenmez ([N01](../research/notes/01-claude-agent-sdk-and-terms.md) §1.2: yalnız `settingSources` kapatmak yetmez) | Tuzak ayar dosyası etkisiz |
| Çalışma dizini | Oturum başına boş ve ayrı dizin ve config dizini; oturum sonunda silinir | Başka oturumun izi okunamaz |
| Ortam ve egress | Alt sürece uygulama secret'ları geçmez; ağ çıkışı yalnız model uç noktasına | Başka host'a bağlantı başarısız |
| İzin sistemi | Runtime'ın kendi permission sistemi **yalnız ikinci hat**; yetki ToolExecutor'da | Runtime her şeye izin verse de yetkisiz çağrı reddedilir |
| Ölçüm mutabakatı | Model çağrıları süreç içi ölçüm noktamızı atlar; kısa ömürlü veya harcama sınırlı kimlik bilgisi ve sağlayıcı kullanım verisiyle mutabakat | Deftere yazılan kullanım sağlayıcı verisiyle eşleşir |

Model çağrıları `ModelPort`'u atladığı için tenant'ın bölge, saklama ve model politikası bu yolda çağrı anında değil, uç nokta izni verilirken uygulanır; delinemediği PoC-1'de ölçülür.

### 6.1 Action yetkilendirme

- Her action manifest'te: stable id + sürüm, input/output şeması, permission, sınıf (`READ | SEARCH | WRITE | DESTRUCTIVE`), egress (`none | tenant_internal | external`), idempotency, geri alınabilirlik (D-047; egress alanı [N09](../research/notes/09-integration-hub-and-marketing-repos.md) önerisine dayanır).
- Policy Enforcement Point modelin dışındadır: yetki, tenant, taint, effect sınıfı, bütçe ve hız limiti sunucuda kontrol edilir.
- MCP tool annotation'ları (`readOnlyHint` vb.) güvenilmeyen bilgidir; yetki kararında kullanılmaz.

### 6.2 Proposed ve executed; approval binding (D-049)

```mermaid
stateDiagram-v2
    [*] --> proposed
    proposed --> approved
    proposed --> rejected
    proposed --> expired
    approved --> executing
    executing --> executed
    executing --> failed
    executing --> outcome_unknown
```

- `ProposedAction` bizim veritabanımızdadır: tenant, ajan, tool + sürüm, `args_hash`, önizleme/diff, risk, gerekli permission, son kullanma, idempotency key, onaylayan.
- Onay **tek kullanımlıktır** ve tam argüman hash'ine ve hedef veri sürümüne bağlıdır; biri değişirse yeniden onay gerekir.
- **"executed" durumunu yalnız backend executor yazar.** Model metni veya istemci history'si kanıt değildir. AI SDK approval sinyali HMAC'siz taklit edilebilir (N02) ve imza özelliği deneyseldir; asıl kaynak veritabanı kaydıdır ve ToolExecutor çalıştırmadan önce onayı orada doğrular.
- `outcome_unknown` (kanonik durum listesi [AI_ARCHITECTURE](../ai/AI_ARCHITECTURE.md) §5'tedir): yan etkinin gerçekleşip gerçekleşmediği bilinmiyor (bu doküman önerisi; dayanak [N04](../research/notes/04-durable-execution-and-jobs.md)). Sorgulanamayan ve idempotent olmayan tool otomatik retry edilmez, insana sorulur.
- Onaylayan, eylem için kendisi yetkili olmalıdır; onay yetkiyi genişletmez.

### 6.3 Prompt injection dayanıklılığı mimaridir (D-091)

| Kontrol | Mekanizma |
|---|---|
| Provenance ve güven etiketi | Her içerik parçası `source, connection, trust` taşır; e-posta, belge, web, MCP sonucu, webhook = untrusted |
| Sticky taint | Untrusted içerik okuyan run sonuna kadar tainted; özet, memory, chunk ve türetilmiş çıktıya yapışır; model temizleyemez |
| Privilege separation | Untrusted içeriği okuyan çıkarım adımı tool'suzdur ve yalnız şemalı çıktı verir |
| Approval escalation | Tainted run'da write, destructive, external ve veri sızdırmaya elverişli action onaya yükselir (D-053); izin/kullanıcı değişikliği, silme ve ödeme tamamen kapalı (N09 önerisi) |
| Argüman bağlama | Alıcı, URL, IBAN gibi sink argümanları trusted kaynaktan gelmeli; untrusted'dan türediyse onay ekranında işaretlenir |
| Onay ekranı | Tam argüman, alıcı, ek ve tetikleyen kaynak gösterilir |
| Egress allowlist | Connector başına host allowlist + SSRF-safe proxy (private IP blok, redirect yeniden doğrulama); genel `http_fetch` yok |
| Output handling | Model çıktısı HTML/JS olarak çalıştırılmaz; uzak resim ve link otomatik yüklenmez (CSP); kapalı `UIBlock` kataloğu; şema doğrulaması sunucuda |
| Memory write gate | Tainted içerik onaysız kalıcı fact veya talimat olamaz |
| Bütçe ve kill switch | Run başına adım, çağrı, alıcı, veri hacmi ve maliyet limiti; anomali durdurma |

**Artık risk:** onay yorgunluğu, manipüle edilmiş görünen metin, yanlış ama zararsız görünen cevap. Classifier yalnız ek sinyaldir.

### 6.4 MCP server'ları ve tool poisoning (D-045)

- Server'ları yalnız yetkili admin kaydeder; kayıt tenant bazlıdır ve onay durumu taşır. Model veya kullanıcı kendi başına server ekleyemez.
- Tool `name + description + inputSchema` hash'i sabitlenir; değişirse tool karantinaya alınır ve diff onayı ister.
- Risk sınıfını biz atarız; bilinmeyen tool en yüksek risk. Tool adları namespace'lenir; description uzunluğu sınırlı ve veri olarak ele alınır.
- Token passthrough yok; audience doğrulaması zorunlu; credential modele ve argümana girmez.
- SaaS'ta tenant tanımlı **stdio komutu yasak**; özel kurulumda yalnız admin, allowlist ve sandbox ile.
- Çıktı boyut/tip limiti ve sanitization; `resource_link` otomatik takip edilmez.
- MCP SDK v2 kullanılır. Agent SDK hâlâ v1 istediği için, kullanılırsa izole worker'da kendi bağımlılığıyla kalır (D-045).

### 6.5 Bağlı hesap verisi ve LLM (D-082)

Her connector bir **veri politikası** beyan eder ve politika motoru LLM'e gönderimden, indekslemeden ve saklamadan önce uygular: LLM'e girebilir mi, embedding'lenebilir mi, saklama süresi, türetilmiş veri TTL'i, provenance.

| Kaynak | Bilinen kısıt ([N10](../research/notes/10-platform-api-access-constraints.md)) |
|---|---|
| Google Workspace | Türetilmiş teknik veri (embedding, memory index) en fazla 30 gün; eğitim/eval yasak; AI ajanları için MCP zorunluluğu (2027-02-01'den) |
| LinkedIn | API verisi varsayılan olarak AI girdisi olamaz; AI ile yanıt üretilemez |
| Slack | Kalıcı kopya/index ve bulk export kısıtı; veriyle model eğitimi yasak |
| Telegram | Business bot mesajları kullanıcı yetkisi olmadan üçüncü taraf API'ye (LLM dahil düşünülmeli) verilemez |

Kullanıcının kendi (delegated) posta kutusu, varsayılan olarak tenant geneli index veya hafızaya akmaz (D-086, N09).

### 6.6 Ham SQL yok (D-046)

Model tipli bir sorgu AST'si üretir; backend alan ve ilişki allowlist'ini doğrular, tenant, scope ve field-level koşulları ekler, parametreli SQL derler; satır, süre ve maliyet limiti uygular. V1'de ham SQL tool'u yoktur (M1 işi). Katman Kysely üstünde incedir; ZenStack denenirse aynı sızıntı testlerini geçmek zorundadır (D-046). Belge/dosya işleyen sandbox'ların ağı, sırrı ve veritabanı erişimi yoktur.

## 7. Secrets ve credentials (D-092)

| Konu | Kural |
|---|---|
| Şifreleme | Kimliği doğrulanmış şifreleme (AES-256-GCM), kayıt başına rastgele nonce, AAD = tenant_id + kayıt id, `key_version` |
| Kütüphane | Bakımı süren bir envelope encryption kütüphanesi sarmalanır (aday: AWS Encryption SDK, raw keyring); **kendi ciphertext formatımızı tasarlamayız** (D-092). Çevrimdışı çalışması doğrulanmadı `[UNVERIFIED]` |
| Anahtar yokluğu | Uygulama **başlamayı reddeder**; düz metne düşen kod yolu yoktur. Bazı açık kaynak araçlar anahtarsız düz metin saklıyor (N09) |
| Anahtar hiyerarşisi | Envelope encryption (D-092): tenant başına rastgele veri anahtarı (DEK), KEK ile sarılı (öneri: SaaS'ta KMS; özel kurulumda env/dosya anahtarı). Anahtar türetme kullanılmaz |
| Tenant purge | Tenant'ın DEK'i **imha edilir** (crypto-shredding). Yedeklerdeki sarılı DEK kopyalarının ömrü de hesaba katılmalı; bkz. "Açık çelişkiler" |
| Rotation | KEK rotasyonu DEK'leri yeniden sarar; DEK rotasyonu arka planda yeniden şifreler; prosedür tatbikatla kanıtlanır; anahtar yedeği veri yedeğinden ayrı tutulur |
| BYOK | Yalnız resmî API anahtarı yolları (D-044); anahtar yazılır, geri okunmaz (maskeli gösterim); doğrulama durumu; rotate/revoke. BYOK hatasında platform anahtarına **sessiz fallback yasak**; OpenRouter'da paylaşımlı kapasiteye düşme varsayılandır ve **kapatılır** (D-043). Multi-tenant SaaS'ta müşteri anahtarı saklamanın Anthropic açısından izinli olduğu `[UNVERIFIED]` |
| OAuth token yaşam döngüsü | `pending_auth → active → degraded/reauth_needed → revoking → revoked`; PKCE, state ve issuer doğrulama; rotating refresh token atomik yazılır; row lock ile tek refresh |
| Revoke / disconnect | Trigger/subscription kapat → provider revoke → credential crypto-delete → sync verisi saklama kuralı → audit. Pasif kullanıcının delegated bağlantıları otomatik revoke |
| Sızıntı yasağı | Secret log, trace, hata, prompt, tool sonucu, export ve repo'ya girmez; model credential görmez; CI'da secret scanning |

Uygulama sırları image'a gömülmez; subprocess veya sandbox'a ortam değişkeni toplu kopyalanmaz.

## 8. Veri koruma ve gizlilik

### 8.1 Sınıflandırma (öneri)

| Sınıf | Örnek | Varsayılan |
|---|---|---|
| Public | Yayımlanmış içerik | Kısıtsız |
| Internal | Olağan işletme kaydı | Tenant içi, yetkiyle |
| Confidential / personal | Müşteri, çalışan, finans verisi | Yetki + audit; LLM gönderimi tenant politikasına bağlı |
| Restricted | Özel nitelikli veri, credential, banka bilgisi | Varsayılan olarak LLM'e gitmez (credential hiçbir zaman) |

### 8.2 Şifreleme

TLS tüm dış bağlantılarda ve sağlayıcı çağrılarında; iç ağ için de hedef. At rest: disk/volume şifreleme + object storage şifreleme + credential ve seçili hassas alanlarda uygulama düzeyi envelope encryption. Disk şifreleme çalışan sisteme erişen saldırgana karşı korumaz. Tüm satırları tenant anahtarıyla şifrelemek arama ve index'i bozduğu için önerilmez (N05).

### 8.3 Saklama ve silme

Silme, türetilmiş veriyi de kapsar: kaynak kayıt → dosya sürümleri → preview/OCR metni → embedding → memory fact ve kaynak bağı → özet ve rapor → cache → arama index'i → run journal içeriği → trace. Yedekler saklama süresi (O-14) dolana kadar veriyi tutar; bu sözleşmede yazılır ve restore sonrası silme talepleri yeniden uygulanır (öneri: silme defteri). Prompt, model yanıtı, belge ve hafıza içeriği log, trace ve audit'e kopyalanmaz (D-065); audit'teki alan düzeyi değişiklik değerleri tenant verisidir ve export, saklama ve silme kurallarına tabidir. Yasal saklamaya tabi kayıtlar purge dışında tutulur (hukuki teyit). Hazır hafıza kütüphaneleri silinen metni tutabiliyor; bu yüzden hafıza kendi şemamızdadır (D-050, D-051, [N03](../research/notes/03-memory-and-retrieval.md)).

### 8.4 Tenant export ve purge

Tablo ve storage registry'sinden üretilir; registry dışı tablo CI'ı kırar. Export yetkili, audit'li ve süreli indirme linklidir. Purge: export + bekleme süresi + çift onay + tenant DEK imhası + doğrulama taraması (canary ile kalan iz = 0). Modül devre dışı bırakmak veri silmez (D-073).

### 8.5 LLM sağlayıcısı alt işleyendir (D-090)

- Sözleşme/DPA, alt işleyen listesi, eğitimde kullanmama, saklama koşulu tenant'a görünür.
- Retention kaynakları arasında gerilim var ("varsayılan saklanmaz" ve "30 gün"); sözleşmeyle netleşmeli. Bazı modeller 30 gün saklama ister; Batch, Files ve code execution ZDR dışıdır ([N01](../research/notes/01-claude-agent-sdk-and-terms.md)). Gateway capability kaydı tenant'ın ZDR ve bölge şartını zorlar.
- Güvenlik uyarısıyla işaretlenen içerik ve yasal zorunluluk her durumda saklanabilir.

### 8.6 Runtime, model ve sağlayıcı koşulları ([N16](../research/notes/16-agent-sdk-openrouter-reassessment.md))

- **Sağlayıcı kararı (D-043, Accepted):** OpenRouter platform sağlayıcısı olarak **birincil adaydır**; doğrudan sağlayıcı alternatifleri korunur. Birincil konumu PoC-1 ölçümleri teyit eder.
- **Claude Agent SDK teknik olarak Claude modellerine kilitli değildir.** Gateway üzerinden başka modele yönlenebilir; ancak Claude dışı model Anthropic tarafından **desteklenmez** ve OpenRouter tarafından **garanti edilmez** (OpenRouter yalnız Anthropic first-party sağlayıcıyla garanti eder). Model seçimi serbestleşse de runtime bağımlılığı aynı kalır.
- **OpenRouter Terms §5.1** hizmeti kendi ürünlerimize gömüp müşterilerimize sunmayı öngörür; **§7** modellere API erişiminin yeniden satışını ve rakip hizmeti yasaklar. Ürüne ham model erişimi, anahtar veya kredi satışı konmaz (D-043). Hukuki görüş değildir.
- §5.1'den doğan yükümlülükler: model koşullarının müşteri sözleşmesine **aktarılması** (flow-down); müşteri ihlallerinden **sorumluluk**, yani kötüye kullanım izleme ve müşteri askıya alma; paylaşılan hesapta **askıya alma riski**, tenant başına workspace ve anahtarla sınırlanır.
- BYOK'ta varsayılan davranış paylaşılan kapasiteye düşmektir; kapatılır ve kapalı olduğu test edilir.

### 8.7 Veri yerleşimi seçenekleri ve sınırları

| Seçenek | Sınır |
|---|---|
| Anthropic birinci taraf API | AB bölgesi yok (`global`/`us`) |
| Bedrock (EU profile) / Vertex (`eu`) | AB işleme mümkün; bazı özellikler yok |
| OpenRouter AB uç noktası (`eu.openrouter.ai`) | Business planında self-serve, DPA SCC içerir; hesap ve faturalama verisi ABD'de işlenebilir. Agent SDK ile çalıştığı `[UNVERIFIED]` |
| Uygulama ve veritabanı barındırma | **Karar (D-034):** Hetzner Cloud, Almanya; Cloudflare Free/Pro TLS'i kendi ağında sonlandırır (§11.5) |
| Özel kurulum (müşteri altyapısı) | Veritabanı müşteride kalır; bulut LLM çağrısı yine dışarı çıkar |
| Self-hosted açık model | Veri dışarı çıkmaz; kalite ve işletme yükü ölçülmedi |
| Türkiye bölgesi | İncelenen LLM sağlayıcılarında doğrulanmadı |

V1 varsayımı bulut LLM'in kabul edildiği ve özel kurulumda dışa çıkışın izinli olduğudur (air-gapped değil).

### 8.8 KVKK / GDPR — açık hukuki sorular

**Bu liste hukuki görüş değildir; hukuk danışmanlığı gerekir** (D-090: danışmanlık koddan bağımsız olarak hemen başlar, gerçek müşteri verisinden, yani M3'ten önce tamamlanır).

- [ ] Veri sorumlusu / veri işleyen rolleri SaaS ve özel kurulumda nasıl ayrılır?
- [ ] KVKK m.9: LLM ve bulut sağlayıcılarına sürekli aktarımın dayanağı ne? Açık rızaya dayandırılamadığı not edildi; standart sözleşme ve Kurum bildirimi ([N10](../research/notes/10-platform-api-access-constraints.md)).
- [ ] Sağlayıcılar KVKK standart sözleşmesini imzalıyor mu? `[UNVERIFIED]`
- [ ] DPA, alt işleyen değişiklik bildirimi ve itiraz süreci.
- [ ] Alt işleyen listesi: LLM sağlayıcıları, OpenRouter, Hetzner, Cloudflare (isteği açık görür); her biriyle DPA.
- [ ] VERBİS yükümlülüğü (bizim ve müşterinin).
- [ ] Aydınlatma metni ve AI ile etkileşim beyanı; yüksek riskli alanlarda (finans, istihdam) nitelikli insan denetimi (sağlayıcı kullanım politikası).
- [ ] İlgili kişi talepleri (erişim, düzeltme, silme) ve yedeklerdeki veri.
- [ ] İhlal bildirim süreçleri ve süreleri.
- [ ] GDPR: işleme dayanağı, AB dışı aktarım mekanizması, DPIA gereği, AB temsilcisi.
- [ ] Destek erişiminin ve uzaktan yönetilen özel kurulumun veri aktarımı niteliği.
- [ ] Yasal saklama süreleri ile silme talebinin çatışması.

## 9. Audit ve governance

### 9.1 Audit edilenler (D-065)

Ajan eylemleri ve onaylar (öneren, onaylayan, args hash, sonuç, taint); dış çağrılar (connector, LLM metadata'sı, egress red'leri); önemli veri değişiklikleri (firma ve ilişkileri, proje ve görev durumu, belge ve belge talebi durumu, inceleme ve onay sonucu, silme, export); authentication olayları; permission, rol, politika, ajan ve entegrasyon değişiklikleri; destek ve break-glass erişimi; secret yönetimi işlemleri.

- İş kaydı değişiklikleri **alan düzeyinde** (eski ve yeni değer) tutulur. Bu kayıt tenant verisidir: aynı izolasyon (`tenant_id`, RLS, yetki) uygulanır ve hassas alanlar maskelenir; secret hiç yazılmaz.
- Prompt, model yanıtı, belge ve hafıza **içeriği** log, trace veya audit'e kopyalanmaz; kimlikle (gerekirse hash ile) referans verilir.
- Saklama süresi tenant ayarıdır; platform asgari süresi hukuk danışmanlığıyla belirlenecektir (O-15).

Audit, kuyruk ve trace saklamasından bağımsızdır (N04). Kullanım defteri (D-004) audit'ten ayrıdır.

### 9.2 Tamper-evidence ve saklama (öneri)

- Append-only tablo: runtime rolünde `UPDATE`/`DELETE` yok; DB trigger ile ek koruma.
- Tenant başına hash zinciri ve periyodik olarak ayrı, yazma-kısıtlı depoya zincir özeti.
- Bu, DB süper kullanıcısına karşı **engelleme değil tespit** sağlar.
- Saklama süresi dolan kayıtları yalnız ayrı, audit'li bir bakım rolü siler; zincir bu silmeyi doğrulanabilir bırakacak biçimde tasarlanır (öneri).
- Tenant kendi audit'ini yetkisi ölçüsünde okuyup export edebilir.

### 9.3 Destek erişimi (D-064)

Talep (gerekçe, ticket, kapsam, süre) → tenant onayı → süreli, asgari yetkili erişim (tercihen salt-okunur) → her işlem audit'te destek kimliğiyle → süre sonunda otomatik iptal → tenant ekranında görünür geçmiş. Destek erişimiyle ajan onayı verilemez, credential okunamaz (öneri).

**Break-glass (acil durum) ayrı bir yoldur** (D-064), normal destek akışının kısayolu değildir: ayrı rol ve credential, süre sınırı, tam audit. Tek insanlı modelde (D-108) iki kişi onayı uygulanamaz; yerine **tenant'ın açık onayı, otomatik tenant bildirimi, süre sınırı ve sonradan inceleme** kullanılır. Onay alınamıyorsa tenant verisine erişilmez. Bu, iki kişilik kontrolden zayıftır; ikinci bir insan katılırsa iki kişi onayına geçilir.

### 9.4 Pilotta güvenli kip, bildirim ve kurtarma (D-109, Accepted)

Pilot için ikinci erişim sahibi **yoktur**. Owner'a ulaşılamadığında üç mekanizma devrededir; kesintiyi önlemez, zararı sınırlar.

| Mekanizma | İçerik |
|---|---|
| **Güvenli kip** | Tek komutla **ve tanımlı alarmlarda kendiliğinden**: ajanlar durur, yazma kapanır, okuma sürer. **Çıkış yalnız owner'ın işlemidir**; AI, ajan veya zamanlanmış iş çıkaramaz |
| **Bildirim** | Dışarıdan erişilebilirlik izleme; yedek yaşı ve hata oranı alarmları; zamanlanmış işler için dead-man's switch |
| **Kurtarma** | Otomatik yedek doğrulaması; betikle geri yükleme provası; yazılı olay kılavuzu |

Öneriler: "yazma kapanır" connector gönderimlerini ve dış kullanıcı yüklemesini de kapsar; kipe giriş ve çıkış audit'lidir; kendiliğinden tetikleyen alarm listesi ve eşikleri C6'da tanımlanır, pozitif ve negatif kontrolle denenir; alarm sisteminin kendisi uygulama sunucusundan bağımsız izlenir. Ajan veya harici model incelemesi ikinci insan sayılmaz; kalıcı silmede "çift onay" = tenant onayı + süre sonunda işletmeci onayı.

**İkinci erişim sahibi kararı M4'ten önce, dış müşteriye hizmet taahhüdü verilmeden yeniden açılır.**

Production erişimi: MFA zorunlu; kodlama ajanları için kalıcı (standing) session yok; ajanlar production credential'ı veya müşteri verisi hiçbir zaman tutmaz. Üretim hatası ayıklamak için ajana yalnız içerik ve secret içermeyen, insanın incelediği özet verilir.

## 10. Güvenli dosya işleme

([N07](../research/notes/07-observability-evals-document-parsing.md) §5.1)

| Kontrol | Kural |
|---|---|
| Tür tespiti | Uzantıya güvenilmez; magic bytes + allowlist; uyuşmazlık reddedilir; metin/CSV ayrıca doğrulanır |
| Limitler | Boyut, sayfa, piksel, satır, süre, bellek |
| ZIP / OOXML | Açılmış toplam boyut, dosya sayısı, sıkıştırma oranı, iç içe derinlik; path traversal ve symlink reddi |
| Macro | `.docm/.xlsm/.pptm` ve eski OLE varsayılan red veya yalnız veri okuma; macro asla çalışmaz; dışa sunulan kopyada macro temizlenir |
| XML | DTD ve external entity kapalı (e-belge XML dahil) |
| Malware | ClamAV ayrı process (GPL-2.0, dağıtım yükümlülüğü hukuk görüşü; bellek ihtiyacı yüksek); özel kurulumda opsiyonel profil |
| Dönüşüm | Ayrı worker: non-root, read-only FS, **ağ yok**, CPU/RAM limiti, iş başına geçici dizin; parser ve LibreOffice sürümleri güncel tutulur |
| Sunum | Ham storage URL gösterilmez; güvenli `Content-Type` ve `Content-Disposition`; aktif içerik ayrı origin veya indirme |
| AI | Belge içeriği untrusted; çıkarım çağrısında tool yok |

## 11. Supply chain, CI/CD ve operasyon (D-093)

### 11.1 Bağımlılıklar

Lockfile + frozen install; sürüm sabitleme; bekleme süreli güncelleme politikası (N06 önerisi: 3–7 gün; acil güvenlik yaması için kayıtlı istisna); build script allowlist'i; lisans taraması (copyleft ve source-available için kapı); her build'de SBOM; dependency ve secret taraması; vendor edilen tarball hash'li. 2026'da görülen olaylar: TanStack Router ailesi, LiteLLM, Composio ([N02](../research/notes/02-agent-frameworks-and-model-gateway.md), [N06](../research/notes/06-stack-backend-frontend.md), [N09](../research/notes/09-integration-hub-and-marketing-repos.md)).

### 11.2 Pipeline

Korumalı `main`, PR zorunlu; CI action'ları commit SHA ile sabit; CI'da production secret yok; image bir kez build edilir, **imzalanır**, SBOM üretilir, staging'den canlıya **digest ile** ilerler; migration ayrı tek seferlik adımdır ve geriye uyumludur; otomatik deploy ve rollback (D-034). Geliştirici makinesi CI runner'ı yapılmaz (N12).

### 11.3 Üçüncü taraf agent skill, hook, plugin ve MCP server inceleme prosedürü

([N11](../research/notes/11-dev-tooling-and-skills.md) §B)

1. Talep kaydı: ihtiyaç, rol, çakışan araç.
2. Tam 40 karakter commit SHA ile pin; `@latest`, branch, tag yok.
3. Lisans okuma; lisans dosyası yoksa kopyalama yok.
4. Çalıştırmadan kod okuma: hook, `.mcp.json`, lifecycle script, binary indirici, ağ çağrıları.
5. Prompt review: zorlayıcı talimat, izin genişletme, uzaktan içerik.
6. Denetlenemeyen parça (binary, minified, runtime download) ayrı onay veya red.
7. Atılabilir sandbox denemesi: gerçek credential yok, egress allowlist ve log, dosya diff'i, uninstall testi.
8. Auto-update kapalı (aracın kendi güncelleyicisi dahil).
9. CODEOWNERS korumalı allowlist kaydı.
10. Güncelleme = yeni inceleme.

Ürün içi MCP server'ları için §6.4 ayrıca uygulanır.

### 11.4 Production erişimi

Kişiye özel hesap, MFA, asgari yetki, paylaşılan parola yok; DB'ye doğrudan insan erişimi istisnadır, süreli ve kayıtlıdır; AI kodlama ajanlarının production credential'ı, kalıcı session'ı ve müşteri verisine erişimi yoktur (§9.4); ayrılan kişinin erişimi aynı gün kapatılır.

### 11.5 Deployment güvenliği (D-034; [DEPLOYMENT_PLAN](../architecture/DEPLOYMENT_PLAN.md), [N13](../research/notes/13-deployment-hetzner-cloudflare-aws.md))

| Konu | Kural |
|---|---|
| Giriş | **Hetzner Cloud + Docker Compose** (karar, D-034) + **Cloudflare Tunnel**; sunucuda dışarıya açık inbound port yok; SSH yalnız Tunnel/Access üzerinden, MFA ile |
| Veritabanı | **Kendi yönettiğimiz PostgreSQL** (D-034). İlk ücretli müşteriyle ayrı sunucuya ve private network'e alınır; öncesinde tek sunucu. Hetzner private network trafiği otomatik şifrelemediği için TLS |
| Cloudflare görünürlüğü | Free/Pro'da istek ve yanıtı açık görür: alt işleyen listesine girer. WAF kuralları sohbet ve yükleme yollarında önce kayıt modunda |
| Akış yanıtları | SSE heartbeat (15–30 sn); Tunnel arabellek ve zaman aşımı davranışı M1'de doğrulanır `[UNVERIFIED]` |
| Image | İmzalı, SBOM'lu, digest ile ilerletilen aynı image; deploy imzayı doğrular (öneri) |
| Özel kurulum | **Aynı image'lar**; Cloudflare **varsayılmaz**: hız sınırı uygulamada, TLS ters vekilde, istemci IP'si yapılandırılabilir **güvenilir vekil listesinden** okunur; domain kodu Cloudflare başlıklarını okumaz; telemetri varsayılan kapalı; varsayılan parola yok |

### 11.6 Backup / restore / DR

Hetzner'de yönetilen PostgreSQL yoktur: yedek, PITR, yükseltme ve izleme **bizim işimizdir**. Kurallar:

- Sürekli WAL arşivi ve PITR; **istemci tarafında şifrelenmiş** yedek **iki ayrı depoya**, biri Hetzner dışında; uygulama dosyaları da ikinci sağlayıcıya eşitlenir.
- Anahtar yedeği veri yedeğinden ayrı; anahtarsız geri yükleme yapılamadığı provada gösterilir.
- **Restore provası M3 kapısıdır**: boş sunucuya PITR ve duman testi, süre kaydedilir. Prova edilmeyen yedek "var" sayılmaz. "Son başarılı yedeğin yaşı" alarmlıdır.
- Paylaşılan şemada tek tenant restore'u zordur: PITR yan instance'a açılıp tenant seçilerek geri yüklenir (N05).
- Yedekleme aracı seçimi açık (aday pgBackRest; 2026'da bakım kesintisi yaşadı, N13).

**Açık kararlar** (sayı bu dokümanda belirlenmez; [OPEN_DECISIONS](../decisions/OPEN_DECISIONS.md)):

| Açık karar | Karar kaydı | Sahip |
|---|---|---|
| RPO ve RTO hedefleri (SaaS; özel kurulum) | O-14; M3 öncesi | Owner |
| Yedek saklama süresi ve konumu | O-14 | Owner + hukuk |
| Audit içeriği ve saklama süresi | O-15 | Owner + hukuk |
| Restore tatbikatı sıklığı; özel kurulumda yedek sorumluluğu | Açık (öneri: O-14 ile birlikte) | Platform + Owner |

### 11.7 CI ve geliştirme işleyişi güvenlik kontrolüdür (D-104, D-105; [DEVELOPMENT_WORKFLOW](../process/DEVELOPMENT_WORKFLOW.md), [N14](../research/notes/14-ci-velocity-and-agent-swarm.md))

- **Tenant sızıntı ve yetki paketleri her PR'da tam koşar**; affected-only seçim bunlara uygulanmaz. Tren ve merge sonrası katmanlarda da koşar.
- Tam paketi zorlayan değişiklikler: lockfile ve build/test/lint yapılandırması; CI iş akışı ve betikleri, Dockerfile, compose; migration, şema, RLS; yetki, kimlik, tenancy, oturum, audit kodu; paylaşılan çekirdek paketler; manifest ve registry; paket ekleme/silme veya bağımlılık değişikliği; **bilinmeyen dosya**.
- **Test kurcalama denetimi:** silinen test, yeni `skip`/`only`, düşürülen eşik, toplu snapshot güncellemesi ve kapı dosyası değişikliği insan onayı ister.
- **Tek toplayıcı zorunlu check** (`gate`): bir güvenlik işi atlanmışsa yeşil olamaz; atlama yalnız seçim betiği "gereksiz" dediğinde kabul edilir ve güvenlik işleri için hiç kabul edilmez.
- **Çalışan ajanlar merge edemez**; merge koordinatörün işidir; yetki, tenancy, migration, finansal kural ve kapı dosyaları insan onayı ister. İnceleyen ajan salt-okunurdur ve yazarın bağlamını görmez.
- **Her kapı pozitif ve negatif kontrolle kanıtlanır**; seçim betiği dahil.
- Üçüncü taraf merge queue uygulamasına özel depoda yazma yetkisi verilmesi ayrı karardır (O-17).

### 11.8 Bağımsız inceleme kanalı: veri kuralı (D-108)

Harici inceleme modeline (ChatGPT) gönderilen her materyal tenant sınırının ve alt işleyen listesinin dışına çıkar. Bu yüzden:

- **Gönderilmez:** secret, credential, müşteri verisi, pilot şirket verisi, mevcut iç sistemin kodu. Anonimleştirilmiş görünen gerçek kayıt da gönderilmez; örnek gerekiyorsa sentetik üretilir.
- **Gönderilir:** gereksinim, tasarım, ADR taslağı, sentetik veriyle PoC ölçümü, istek üzerine yeni ürünün PR diff'i (secret taramasından sonra).
- İnceleme çıktısı **karar değil, karar girdisidir**; untrusted içerik gibi doğrulanır. Kabul edilen bulgu ADR veya issue'ya işlenir, reddedilen gerekçesiyle kaydedilir; anlaşmazlıkta owner karar verir.
- Kontrol (öneri): gönderim paketi elle serbest seçimle değil, izinli yollardan üretilir ve gönderim öncesi secret taraması yapılır.

## 12. Roadmap bazında güvenlik kabul kapıları

Kilometre taşı ve artım adları [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md) ile aynıdır. Güvenlik içeriğinin artımlara dağılımı ve test katmanları (T1–T9) bu dokümanın önerisidir. Takvim yoktur.

**Veri kuralı (D-110):** geliştirme ve V1'e kadar bütün kapılar **yalnız sentetik veri** kullanır. Pilot şirket geliştirme sırasında platformu kullanmaz. Gerçek veri ilk kez V1 sonrasındaki pilot testinde ve yalnız §12.1 listesi tamamlandıktan sonra girer. Veri taşınmaz; boş başlanır.

**Runtime PoC (PoC-0, PoC-1):** dört adayda aynı yetki sınırı; her tool call ToolExecutor'dan; harici runtime için §6.0 kontrolleri; kullanım mutabakatı; API anahtarı ve harcama tavanı.

### M1 — İnce dikey dilim

| Artım | Güvenlik açısından doğru olması gereken |
|---|---|
| A1 İskelet | §11.7 CI kapıları; tenant, auth denemesi, organizasyon ağacı; `withTenantTx` tek kapı; `SET LOCAL` gerçek pooling modunda; T1, T2 ve sızıntı paketinin mutation kanıtı (T8); secret fail-closed |
| A2 Yetki | CASL sarmalı policy engine, veri kapsamı, explain; T5 |
| A3 Kayıt ve CRM | Manifest'te zorunlu permission; firma, ilişki ve kişi route'larında T3; audit |
| A4 İş yönetimi | Proje ve görev route'ları T3'e kendiliğinden girer; kayıtlar ağaç düğümü taşır |
| A5 Asistan: okuma | ToolExecutor, typed query (ham SQL yok), T4, canary (T6), kullanım defteri |
| A6 Asistan: yazma | `ProposedAction`, hash bağlı onay, sahte onay reddi, yinelenen işlem eval'i |

M1 kapısı: her tablo, API rotası ve AI aracı için iki-tenant testi %100; yetki, izolasyon ve yinelenen işlem eval'leri %100.

> **Not (staging ertelendi):** Staging ve deploy/rollback, deployment gerçekten gerekene kadar ertelendi (owner koşulu, D-112). A1 iki-tenant gösterimi yerel Compose ortamında yapılır. Staging'e bağlı A1 kapıları AÇIK kalır ve henüz geçilmedi olarak raporlanır.

### M2 — İlk satılabilir akış

| Artım | Güvenlik açısından doğru olması gereken |
|---|---|
| B1 Belgeler | §10 kontrolleri; ön imzalı URL ve storage yolu testleri (T7) |
| B2 Belge talepleri | Talep durumu yalnız yetkili action ile değişir; audit |
| B3 Document Intelligence | Tool'suz çıkarım, taint etiketi, tainted oturumda yazmanın onaya yükselmesi, injection korpusu |
| B4 İnceleme ve onay | Onaylayan yetkisi sunucuda; notlar kaydın scope'unu izler; yüksek riskli action işareti |
| B5 Konfigürasyon ve pack | Pack yetki genişletmesi dry-run'da görünür; pack'te kod yok; etiketler yetki, audit ve tool kimliklerini değiştirmez |
| B6 Rapor ve hafıza | Özet isteyenin scope'uyla üretilir, kaynak bağları yetki kontrolünden geçer; hafıza görünürlüğü testi (PoC-7) |

M2 kapısı: M1 kapıları; PoC-5 ve PoC-6 (hafıza için PoC-7) geçmiş; çekirdekte sektöre özgü ad veya kavram yok.

### M3 — V1'in tamamlanması ve pilot testi

| Artım | Güvenlik açısından doğru olması gereken |
|---|---|
| C1 Ajan çalıştırma (PoC-8) | Service identity, bütçe, durdurma ve iptal, dayanıklılık paketi |
| C2 Otonomi politikası | Risk kademeleri, taint birleşimi, yüksek riskli alanda kapatılamayan onay |
| C3 E-posta | Egress allowlist, credential şifreleme, şirket ve kullanıcı hesabı ayrı; alıcı yetkisi gönderim anında |
| C4 Dış kullanıcı | §3.7 kontrolleri ve **T9 yeşil** |
| C5 Configuration Engine | AI önerisi doğrulama, diff ve insan onayı olmadan uygulanmaz |
| C6 Operasyon | D-109 üçlüsü (güvenli kip, bildirim, kurtarma); export ve purge |

**V1 kabul kapıları (sentetik veriyle):** dayanıklılık paketi; M1–M3 senaryoları uçtan uca; T1–T9 yeşil.

**Pilot testi:** V1 kapılarından sonra, pilot şirketin kendi verisiyle; ön koşul §12.1.

### M4 — Ticari SaaS hazırlığı

Sağlayıcı ve maliyet ölçümleri (PoC-9); BYOK anahtar kasası; SSO; süper admin panelinde destek erişimi akışı; CSV/Excel içe aktarma (önizleme; tenant ve yetki ataması sunucuda; dosya untrusted); abuse ve rate limit; **ikinci erişim sahibi kararı** ve destek, nöbet, olay müdahale modeli dış müşteri taahhüdünden önce.

### 12.1 Gerçek veri öncesi güvenlik kapıları

Pilot testinde gerçek veri sisteme girmeden önce tamamı doğru olmalıdır. Pilotun sahibin kendi şirketi olması hiçbir maddeyi gevşetmez.

- [ ] V1 kabul kapıları geçildi; T1–T9 release sürümünün kendisinde yeşil; yetki, izolasyon ve yinelenen işlem eval'leri %100.
- [ ] Hukuk danışmanlığı tamamlandı; veri işleme sözleşmeleri, alt işleyen listesi, aydınlatma metinleri ve yurt dışı aktarım dayanağı yazılı.
- [ ] LLM sağlayıcısı saklama ve bölge koşulları tenant ile yazılı olarak paylaşıldı.
- [ ] Bağımsız güvenlik incelemesi yapıldı (§11.8 veri kuralıyla).
- [ ] Taint takibi, egress allowlist ve risk kademeli otonomi politikası testli.
- [ ] Yüksek riskli alan action'ları işaretli; bu action'larda onay kapatılamıyor ve AI beyanı görünüyor.
- [ ] Güvenli kip elle ve alarmla tetiklenerek denendi; çıkış yalnız owner ile mümkün.
- [ ] Erişilebilirlik izleme, yedek yaşı ve hata oranı alarmları ve dead-man's switch denendi.
- [ ] Otomatik yedek doğrulaması çalışıyor; betikle geri yükleme provası başarılı ve süresi kayıtlı; RPO/RTO kararı verildi (O-14); olay kılavuzu yazılı.
- [ ] Audit saklama süresi belirlendi (O-15).
- [ ] Destek erişimi ve break-glass akışı (tenant onayı, bildirim, süre, inceleme) test edildi; MFA zorunlu; ajanlarda production session ve credential yok.
- [ ] Tenant export ve kalıcı silme (DEK imhası dahil) sentetik tenant'ta uçtan uca doğrulandı.
- [ ] Log ve trace'te canary ve secret taraması temiz.

## Açık çelişkiler

Yalnız hâlâ açık olan noktalar:

1. **Anthropic saklama beyanları:** "varsayılan olarak saklanmaz" ve "30 gün". Sözleşme ve yazılı teyit (Ek B).
2. **Agent SDK koşulları:** SaaS içinde müşterinin kendi anahtarıyla ve OpenRouter üzerinden kullanım ([ADR-0027](../decisions/adr/0027-model-access-in-the-offer.md): müşteriye API anahtarı verilmez; kendi Anthropic anahtarımızla sunum yoktur); Anthropic yazılı teyidi (N16 §6).
3. **Doğrulanmamış davranışlar:** transaction pooler altında `SET LOCAL` (M1); Tunnel arkasında SSE (M1); Agent SDK ile `eu.openrouter.ai` (PoC-1).
4. **Yüksek riskli alan kapsamı:** hangi action'ların girdiği doğrulanmadı (Ek B).
5. **Crypto-shredding ve yedekler:** yedekteki sarılı DEK kopyası imhayı geciktirir; O-14 ile çözülmeli.
6. **Güvenli kip tetikleyicileri:** hangi alarmların kipi kendiliğinden açacağı ve eşikleri henüz tanımlı değil (C6).
