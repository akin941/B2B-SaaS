# Architecture Overview — AI Business OS

Durum: Proposed — Phase 0, 2026-12-22

Bu doküman Phase 0'ın yönetici özeti (çıktı A) ve önerilen sistem mimarisidir (çıktı E). Kararların gerekçesi [DECISION_REVIEW](DECISION_REVIEW.md) içindedir; burada yalnız sonuç ve yapı anlatılır. Ayrıntı dokümanları: [AI](../ai/AI_ARCHITECTURE.md), [Agent](../ai/AGENT_ARCHITECTURE.md), [Memory](../ai/MEMORY_ARCHITECTURE.md), [Security](../security/SECURITY_ARCHITECTURE.md), [Domain model](../data/DOMAIN_MODEL.md).

---

## Bölüm A — Executive Architecture Review

### A.1 Vizyon değerlendirmesi

Hedef, şirketin yetkili verisini ve işlemlerini doğal dille yönetebilen bir AI çekirdeği ile onun çevresinde sözleşmeli modüllerden oluşan bir işletme platformudur. Vizyon teknik olarak yapılabilir, ancak iki koşulla:

1. **Kapsam daraltılır.** Modül kataloğunun tamamı, olgun ERP'lerin onlarca yılda ulaştığı yerdir. Tek insan geliştirici ve AI ajanlarıyla yürüyen bir projede (D-108) tek gerçekçi yol tek dikey ve tek uçtan uca akıştır (D-001).
2. **Farklılaşma doğru yere konur.** Araştırma, ajanların MCP üzerinden kayıt oluşturup güncellemesinin artık standart olduğunu gösterdi: Odoo 20, Frappe, Twenty ve Dynamics 365 bunu sunuyor. "AI-native" etiketi ayırt edici değil. Ayırt edici olabilecek şey, **her modülün ilan ettiği tipli action'lar ve bunların önizleme, onay, geri alma ve denetimle çalışmasıdır**. Bu bir hipotezdir; müşteriyle doğrulanmadı.

### A.2 Genel mimari yaklaşım

| Konu | Karar | Karar ID |
|---|---|---|
| Yapı | TypeScript modular monolith; modül başına paket, CI'da zorlanan sınırlar | D-010 |
| Veri | Düz PostgreSQL 18 + pgvector; paylaşılan şema, `tenant_id`, FORCE RLS | D-025, D-061 |
| Tek kayıt | Tek action/query kaydı: API, arayüz, workflow ve AI araçları oradan türer | D-013, D-047 |
| AI runtime | Ön seçim yok: dört adaylı PoC-1 karar verir. Runtime her durumda `AgentRuntime` portunun arkasında; yetki, onay ve kayıt bizim framework'süz çekirdeğimizde ([RUNTIME_BOUNDARIES](../ai/RUNTIME_BOUNDARIES.md)) | D-040, D-041 |
| Sağlayıcı | Model bağımsızlığı sözleşmede, kalite garantisi kademeli; OpenRouter aday platform sağlayıcısı | D-042, D-043 |
| AI veri erişimi | Tipli sorgu katmanı; V1'de ham SQL yok | D-046 |
| AI yazma | Yalnız domain action'ları üzerinden; risk kademeli otonomi; yüksek riskli alanlarda zorunlu insan onayı | D-053 |
| Ajan çalıştırma | pg-boss üstünde ince adım günlüğü; genel amaçlı workflow motoru yazılmaz | D-030, D-054 |
| Altyapı bileşenleri | Önce benimse veya sarmala; yalnız ürüne özgü olan yazılır ([BUILD_VS_ADOPT](BUILD_VS_ADOPT.md)) | D-106 |
| Barındırma | Hetzner Cloud + Docker Compose + Cloudflare; AWS'ye taşınabilir ([DEPLOYMENT_PLAN](DEPLOYMENT_PLAN.md)) | D-034 |
| Geliştirme | Hedefli CI, merge train, çekirdek oturduktan sonra agent swarm ([DEVELOPMENT_WORKFLOW](../process/DEVELOPMENT_WORKFLOW.md)) | D-104, D-105 |
| Hafıza | PostgreSQL içinde kaynaklı fact tablosu + hybrid retrieval; graph veritabanı yok | D-050, D-051 |
| Belge | Tek hat: deterministik parser → LLM → deterministik doğrulama → inceleme | D-052 |
| Yetki | Uygulama içi RBAC + veri kapsamı; tek politika motoru; RLS ikinci hat | D-060, D-062 |
| Uyarlama | Code-first çekirdek + metadata uzantı; pack yalnız veri | D-012, D-070 |
| Dağıtım | Özel kurulum = aynı image, aynı şema, tek tenant | D-002 |

Brief'teki önerilerden ayrıldığımız başlıca noktalar: Supabase bağımlılık değil; Next.js uygulama kabuğu değil; NestJS yerine daha hafif bir stack; knowledge graph ve Nango, Langfuse, OpenFGA gibi ek bileşenler V1'de yok; yol haritası yatay katmanlar yerine dikey dilimlerle ilerliyor. Agent runtime konusunda ilk değerlendirmedeki ön seçim owner geri bildirimiyle kaldırıldı; karar dört adaylı PoC'ye bırakıldı.

### A.3 En önemli teknik riskler

Tam liste [RISK_REGISTER](RISK_REGISTER.md) içindedir. Kararı en çok etkileyenler:

1. **Kapsam ve tek kişiye bağımlılık.** Kod yazma kapasitesi ajanlarla boldur; kıt olan tek insanın dikkatidir (karar, yüksek riskli inceleme, pilot, operasyon). Diğer bütün riskleri büyütür.
2. **Veri yerleşimi ve KVKK.** Anthropic'in birinci taraf API'sinde AB bölgesi yok; yurt dışına sürekli aktarım açık rızaya dayandırılamıyor. Türkiye'deki özel kurulum müşterileri için bu sözleşmesel ve hukuki bir konu.
3. **Agent runtime ve koşullar.** Runtime adaylarının kaynak tüketimi, ölçüm doğruluğu ve Claude dışı modellerdeki davranışı ölçülmedi. Agent SDK'yı SaaS içinde kullanmanın ticari koşulu ve satıcının desteklemediği yapılandırmalar (Claude dışı model) ayrı risklerdir; yazılı teyit ve PoC-1 gerekir.
4. **Tenant izolasyonu.** Yanlış veritabanı rolü RLS'i tamamen devre dışı bırakır; RLS enjekte edilmiş SQL'e karşı korumaz.
5. **Harici içerikle yönlendirme (prompt injection).** Otonom ajan ve bağlı hesaplar birleşince etki büyür; savunma modelin dışında olmak zorunda.
6. **Platform API koşulları.** Google, LinkedIn, Slack, TikTok ve WhatsApp'ın AI ve veri saklama kısıtları tek tip bir veri gölünü imkânsız kılıyor.
7. **Belge okuma doğruluğu.** Türkçe belgelerde hiçbir ölçüm yok.
8. **Inner-platform etkisi.** Metadata katmanı kontrolsüz büyürse kendi framework'ümüzü yeniden yazarız.

### A.4 Teknik yapılabilirlik

Önerilen mimarinin her parçası bilinen desenlere dayanıyor; araştırma, hiçbir parçanın henüz kanıtlanmamış bir teknolojiye bağlı olmadığını gösterdi. Belirsizlik teknolojide değil, şu üç yerde: (a) bize özgü parçaların maliyeti (yetki ve onay çekirdeği, kullanım defteri, pack motoru), (b) ölçülmemiş nitelikler (Türkçe belge doğruluğu, hafıza kalitesi, görev başına maliyet), (c) hukuki ve ticari koşullar. Bu yüzden hedefli PoC'ler öneriyoruz. M1'in başlamasını bloke eden PoC yoktur; yalnız AI kısmı runtime PoC'sini bekler, diğerleri ilgili kilometre taşından önce tamamlanır: [PROOF_OF_CONCEPT_PLAN](../research/PROOF_OF_CONCEPT_PLAN.md).

### A.5 Önerilen başlangıç kapsamı

Owner kararları (D-107, D-110): ürün mevcut iç sistemin yeniden tasarlanmış bir sürümü değildir. **Ortak çekirdek** sektörden bağımsız yeteneklerden oluşur: organizasyon, yetkilendirme, CRM, iş yönetimi, belge yönetimi, AI, konfigürasyon ve audit. Sektör dili ve sektöre özgü yapı pack'te yaşar. İlk Industry Pack profesyonel hizmet şirketleri içindir; pilot şirket V1 tamamlanınca kendi verisiyle test eder.

- **M1 — ince dikey dilim:** tenant, kimlik, rol ve kapsam; iki çekirdek modül (CRM; iş yönetimi); action/query kaydı; modüller arası soruları yanıtlayan ve üç yazma işlemini önizlemeyle öneren/gerçekleştiren asistan; audit; kullanım defteri; sızıntı testleri ve eval kapıları.
- **M2 — ilk satılabilir akış:** belge yönetimi, belge talepleri, Document Intelligence, genel inceleme ve onay; özel alanlar; ilk Industry Pack "profesyonel hizmetler" (terminoloji etiketleri ve şablonlar).
- **M3 — V1 ve pilot testi:** zamanlanmış ve olay tetiklemeli ajanlar; e-posta; dış kullanıcının belge yüklemesi; AI destekli kurulum; güvenli kip ve kurtarma mekanizmaları. V1 tamamlanınca pilot şirket kendi verisiyle test eder.

Stok, satış ve satın alma modülleri ikinci pack'e; zaman kaydı, hizmet faturası ve e-belge entegrasyonu V1 sonrasına ertelendi. Yol haritası insan-hafta tahmini içermez; iş artımlara bölünmüştür ve takvim ilk artımlarda ölçülen hızdan üretilecektir (D-108).

Ayrıntı ve kabul kapıları: [DELIVERY_ROADMAP](../roadmap/DELIVERY_ROADMAP.md).

### A.6 Alternatif yaklaşımlar

| Alternatif | Ne kazandırır | Neden önermiyoruz |
|---|---|---|
| Mevcut bir açık kaynak ERP'yi (Odoo, ERPNext, Twenty) temel almak | Yıllarca domain işi hazır gelir | Lisanslar (LGPL, GPL, AGPL ve ticari dosyalar) kapalı kaynak ürün ve müşteriye dağıtımla çatışır; mimari AI sözleşmesi etrafında kurulmamış. |
| Yalnız "AI katmanı" olmak: mevcut ERP'lerin üstünde ajan platformu | Kapsam çok küçülür | Veri bütünlüğü ve action sözleşmesi başkasının sisteminde kalır; farklılaşma hipotezi uygulanamaz. Ancak ciddi bir B planıdır. |
| Claude Managed Agents üzerine kurmak | Agent döngüsü ve sandbox hazır | Beta; ZDR dışı; self-host lisansı binary'nin müşteriye dağıtımını yasaklıyor; özel kurulumla uyuşmuyor. |
| Yalnız SaaS, özel kurulum yok | Operasyon ve destek çok basitleşir | Owner'ın Türkiye B2B hedefiyle çelişir. Yine de özel kurulumun M3'e kadar ertelenmesi makul. |
| Tam metadata-driven platform (Frappe/Twenty tarzı) | Low-code esnekliği | Inner-platform riski; finans ve stok bütünlüğü metadata'ya emanet edilemez. |

---

## Bölüm E — Önerilen Sistem Mimarisi

### E.1 System context

```mermaid
flowchart LR
  subgraph Kullanicilar
    U1["Şirket çalışanı"]
    U2["Şirket yöneticisi"]
    U3["Dış paydaş"]
    U4["Platform süper admin"]
  end
  SYS["AI Business OS"]
  subgraph DisSistemler["Dış sistemler"]
    LLM["LLM sağlayıcıları"]
    MAIL["E-posta ve takvim"]
    EDOC["e-Belge entegratörü"]
    PAY["Ödeme sağlayıcısı"]
    MKT["Pazaryeri ve e-ticaret"]
    MCP["Müşteri MCP sunucuları"]
    IDP["Kurumsal kimlik sağlayıcı"]
  end
  U1 --> SYS
  U2 --> SYS
  U3 --> SYS
  U4 --> SYS
  SYS --> LLM
  SYS <--> MAIL
  SYS <--> EDOC
  SYS <--> PAY
  SYS <--> MKT
  SYS <--> MCP
  SYS --> IDP
```

### E.2 Container diagram

Zorunlu durum deposu yalnız PostgreSQL ve S3-uyumlu depolamadır. API ve worker aynı kod tabanının iki çalışma kipidir.

```mermaid
flowchart TB
  WEB["Web uygulaması<br/>Vite SPA"]
  subgraph APP["Uygulama - aynı image"]
    API["API süreci<br/>Fastify, HTTP ve akış"]
    WRK["Worker süreci<br/>işler ve ajan çalışmaları"]
    SBX["İzole belge worker'ı<br/>opsiyonel, PoC'ye bağlı"]
  end
  PG[("PostgreSQL 18<br/>iş verisi, olaylar ve kuyruk,<br/>çalışma kayıtları, vektörler, audit")]
  S3[("S3-uyumlu depolama<br/>dosyalar ve belge sürümleri")]
  AUTH["Kimlik sağlayıcı<br/>auth portu arkasında"]
  EXT["Dış sistemler<br/>LLM, e-posta, e-belge, MCP"]
  WEB --> API
  API --> PG
  API --> S3
  API --> AUTH
  WRK --> PG
  WRK --> S3
  WRK --> EXT
  API --> EXT
  WRK --> SBX
```

### E.3 Component diagram (monolith içi)

```mermaid
flowchart TB
  subgraph Platform["Platform çekirdeği"]
    TEN["Tenancy ve entitlement"]
    IAM["Identity ve Access<br/>politika motoru"]
    REG["Module Registry<br/>action/query kaydı"]
    META["Metadata ve pack motoru"]
    AUD["Audit"]
    OUT["Olaylar - pg-boss"]
    JOB["İş kuyruğu"]
  end
  subgraph AI["AI çekirdeği"]
    RT["AgentRuntime"]
    GW["Model gateway"]
    BDAL["Business Data Access Layer<br/>tipli sorgu ve action çağrısı"]
    POL["Action politika motoru"]
    CTX["Context motoru"]
    MEM["Hafıza"]
    DOC["Document Intelligence"]
    RUN["AgentRunExecutor<br/>adım günlüğü"]
  end
  subgraph Mods["İş modülleri"]
    CRM["CRM<br/>firma, ilişki, kişi"]
    WRK2["İş yönetimi<br/>proje, görev"]
    DMS["Belge yönetimi<br/>belge, belge talebi, inceleme"]
    NXT["Sonraki pack modülleri<br/>stok, satış, finans ..."]
  end
  subgraph Hub["Integration Hub"]
    CON["Connector çerçevesi"]
    OAU["OAuth ve kimlik bilgisi kasası"]
    MCPC["MCP istemcisi"]
  end
  Mods --> REG
  RT --> BDAL
  BDAL --> REG
  BDAL --> IAM
  RT --> POL
  RT --> GW
  RT --> CTX
  CTX --> MEM
  RUN --> RT
  RUN --> JOB
  DOC --> GW
  Mods --> OUT
  OUT --> JOB
  CON --> OAU
  CON --> REG
  REG --> AUD
```

Kurallar:

- Bir modül başka bir modülün tablosuna doğrudan erişmez; yalnız ilan edilmiş query ve action'ları kullanır.
- AI çekirdeği iş modüllerini tanımaz; yalnız kaydı (registry) tanır. Yeni modül, AI koduna dokunmadan kullanılabilir hâle gelir.
- Connector'lar da action ve trigger'larını aynı kayda ilan eder.

### E.4 Deployment diagram

```mermaid
flowchart LR
  subgraph SaaS["Bulut SaaS - çok tenant'lı"]
    CF["Cloudflare"]
    V1["VPS veya VM<br/>Docker Compose"]
    PGS[("Yönetilen PostgreSQL<br/>PITR ve yedek")]
    R2[("Nesne depolama")]
    CF --> V1
    V1 --> PGS
    V1 --> R2
  end
  subgraph Ozel["Özel kurulum - tek tenant"]
    RP["Ters vekil ve TLS"]
    V2["Müşteri veya ayrılmış sunucu<br/>aynı image"]
    PGO[("PostgreSQL")]
    S3O[("Müşterinin S3-uyumlu deposu")]
    RP --> V2
    V2 --> PGO
    V2 --> S3O
  end
  REL["Sürüm kanalı<br/>imzalı image"] --> V1
  REL --> V2
```

İki kurulum arasındaki fark konfigürasyondur: kimlik sağlayıcı, depolama uç noktası, LLM sağlayıcı ve bölge, OAuth uygulama kayıtları. Kod yolu aynıdır (D-002).

### E.5 Module architecture

Her modül bir pakettir ve tipli bir manifest dışa verir:

| Manifest bölümü | İçerik | Kim kullanır |
|---|---|---|
| `dependencies` | Gerekli modüller ve sürüm aralıkları | Registry, pack doğrulama |
| `entities` | Entity tanımları, ilişkiler, özel alan kabul noktaları | Sorgu katmanı, arayüz, AI şema keşfi |
| `queries` | Tipli, yetki kapsamlı sorgular | API, arayüz, AI |
| `actions` | Giriş şeması, sınıf (READ / SEARCH / WRITE / DESTRUCTIVE), önizleme fonksiyonu, idempotency, geri alma bilgisi | API, arayüz, workflow, AI |
| `events` | Yayımlanan ve dinlenen olaylar | Olay kuyruğu, ajan tetikleyicileri |
| `permissions` | `module.resource.action` kataloğu | Politika motoru, rol arayüzü |
| `migrations` | SQL migration'ları | Deploy |
| `ui` | Görünüm ve form tanımları | Arayüz |

Modül yaşam döngüsü: `deployed → entitled → enabled → purged` (D-073).

### E.6 Tenant isolation boundaries

```mermaid
flowchart TB
  REQ["İstek veya iş"] --> CTXT["Tenant ve aktör bağlamı<br/>zorunlu, türetilmiş"]
  CTXT --> G1["API guard"]
  G1 --> G2["Domain servisi<br/>politika motoru"]
  G2 --> G3["Sorgu filtresi<br/>tenant ve kapsam koşulu"]
  G3 --> G4["PostgreSQL RLS<br/>uygulama rolü, SET LOCAL"]
  CTXT --> ST["Depolama: tenant ön ekli yol"]
  CTXT --> VE["Vektör ve hafıza: tenant ve görünürlük filtresi"]
  CTXT --> JB["İş kuyruğu: tenant ve aktör alanı zorunlu"]
  CTXT --> LG["Log ve iz: tenant etiketi, içerik yok"]
  CTXT --> LL["LLM çağrısı: tenant başına anahtar ve profil"]
```

Her sınır için otomatik test tanımlıdır; ayrıntı [SECURITY_ARCHITECTURE](../security/SECURITY_ARCHITECTURE.md).

### E.7 Agent architecture

```mermaid
sequenceDiagram
  participant T as Tetikleyici
  participant X as AgentRunExecutor
  participant R as AgentRuntime
  participant G as Model gateway
  participant P as Politika motoru
  participant A as Domain action
  participant J as Adım günlüğü
  T->>X: çalışma başlat (tenant, ajan kimliği)
  X->>J: run kaydı, lease al
  loop her adım
    X->>R: sonraki adım
    R->>G: model çağrısı
    G-->>R: araç çağrısı önerisi
    R->>P: yetki, risk kademesi, taint, bütçe
    alt otomatik izinli
      R->>J: araç niyeti (idempotency anahtarı)
      R->>A: action çalıştır
      A-->>R: sonuç
      R->>J: araç sonucu
    else onay gerekli
      R->>J: ProposedAction, beklemede
      Note over X,J: çalışma askıya alınır, onayla devam eder
    end
  end
  X->>J: tamamlandı
```

Çökme veya yeniden başlatmadan sonra çalışma, günlükteki son tamamlanmış adımdan devam eder; tamamlanmış model çağrısı ve yan etki tekrarlanmaz (D-054). Ayrıntı: [AGENT_ARCHITECTURE](../ai/AGENT_ARCHITECTURE.md).

### E.8 AI data access architecture

```mermaid
flowchart LR
  M["Model"] -->|"sorgu AST'si veya action çağrısı"| B["Business Data Access Layer"]
  B --> V["Şema doğrulama<br/>manifest'e göre"]
  V --> Z["Yetki: kullanıcı ∩ ajan kapsamı"]
  Z --> Q["Derleyici: tenant ve kapsam koşulları eklenir"]
  Q --> D[("PostgreSQL - uygulama rolü, RLS")]
  Z --> AC["Domain action<br/>doğrulama, transaction, invariant, audit"]
  AC --> D
  B --> S["Keşif: modüller, entity'ler,<br/>ilişkiler, özel alanlar, araç arama"]
```

Model hiçbir zaman SQL yazmaz ve veritabanına bağlanmaz (D-046). Araç listesi küçük tutulur; modül araçları talep üzerine keşfedilir.

### E.9 Memory architecture (özet)

- Kesin operasyonel veri (görev durumu, son tarih, belge durumu, tutar, bakiye) her zaman SQL kayıtlarından okunur.
- Hafıza; kaynak, güven, geçerlilik zamanı ve görünürlük kapsamı taşıyan fact'lerden oluşur.
- Retrieval; vektör ve tam metin aramasını birleştirir ve yetki filtresini sorgu anında uygular.
- Kaynağın veri politikası (ör. bağlı hesaptan gelen veride saklama süresi) fact'e miras kalır.

Ayrıntı: [MEMORY_ARCHITECTURE](../ai/MEMORY_ARCHITECTURE.md).

### E.10 Event and workflow architecture

```mermaid
flowchart LR
  ACT["Domain action<br/>iş verisi ve olay aynı transaction'da"] --> Q[("pg-boss<br/>yayın/abonelik ve kuyruklar")]
  Q --> H1["Modül olay işleyicileri"]
  Q --> H2["Ajan tetikleyicileri"]
  Q --> H3["Connector senkronu ve webhook"]
  Q --> H4["Bildirimler"]
  SCH["Zamanlayıcı"] --> Q
  WH["Gelen webhook ve e-posta"] --> Q
```

İş verisi ve olayı aynı transaction'da yazılır (pg-boss'un transaction bağdaştırıcısıyla; ayrı bir outbox bileşeni yazılmaz); tüketiciler idempotent'tir. Workflow şablonları, modüllerin ilan ettiği action ve event'lerden kurulur; serbest kod içermez (D-074).

### E.11 Authorization architecture

- Rol, `module.resource.action` izinlerinin kümesidir; her izin bir veri kapsamı taşır: own, team, department, organization.
- Tek bir organizasyon ağacı vardır (tüzel kişi → şube → departman → ekip). Rol ataması isteğe bağlı olarak bir alt ağaca bağlanır; şirket veya şube kısıtı ayrı bir mekanizma gerektirmez.
- Tek politika motoru hem insan hem ajan kimliği için karar verir ve kararını açıklayabilir.
- "Kullanıcı adına" çalışan asistanın yetkisi kullanıcı ile ajanın kesişimidir; otonom ajan yalnız kendi service identity kapsamıyla çalışır.
- Platform süper admin'i varsayılan olarak tenant verisini göremez; destek erişimi süreli ve kayıtlıdır. Acil durum erişimi iki kişi onayı ve tenant bildirimi gerektirir.
- Tenant'ın değiştiremeyeceği platform sınırları vardır. Örnek: sağlayıcı kullanım politikasının yüksek riskli saydığı alanlardaki (kişilerin finansı, istihdamı, hukuki hakları) action'larda insan onayı kapatılamaz (D-053).

Ayrıntı: [SECURITY_ARCHITECTURE](../security/SECURITY_ARCHITECTURE.md).

### E.12 Integration architecture

```mermaid
flowchart TB
  subgraph Sozlesme["Connector sözleşmesi"]
    C1["Kimlik ve auth şeması"]
    C2["Bağlantı yaşam döngüsü<br/>yenileme, iptal, yeniden yetkilendirme"]
    C3["Tipli action ve trigger'lar"]
    C4["Senkron imleçleri ve idempotency"]
    C5["Webhook imza doğrulama"]
    C6["Hız sınırı ve hata sınıflandırması"]
    C7["Veri politikası<br/>LLM'e girebilir mi, saklama, TTL"]
  end
  Sozlesme --> REG["Action/query kaydı"]
  REG --> AI["AI araçları - güvenilmeyen içerik etiketiyle"]
  KASA["Şifreli kimlik bilgisi kasası"] --> Sozlesme
  MCPS["MCP sunucuları<br/>tenant başına izin listesi"] --> Sozlesme
```

İki e-posta kimliği (şirketin merkezi ajan hesabı ve kullanıcının kendi hesabı) ayrı bağlantı kayıtlarıdır ve ayrı kapsam taşır (D-086). Connector'dan dönen her içerik güvenilmeyen veridir (D-091).

---

## Sonraki adım

Bu mimari, owner kararları ([OPEN_DECISIONS](../decisions/OPEN_DECISIONS.md)) ve PoC sonuçlarıyla kesinleşir. Kararlar kabul edildiğinde her biri `docs/decisions/adr/` altında kısa bir ADR'ye dönüşür.
