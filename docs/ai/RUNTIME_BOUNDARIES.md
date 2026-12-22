# Runtime Boundaries — AI Core, AgentRuntime, ModelPort, Model Gateway

Durum: port sınırları D-040 ile kabul edildi (owner, 2026-12-22); arayüz ayrıntıları PoC-1 ile doğrulanır

Bu doküman dört kavramın sorumluluğunu ve aralarındaki bağımlılık yönünü tanımlar. Amaç tek cümledir: **ürünün domain mantığı ve güvenlik kuralları hiçbir agent framework'üne bağımlı olmaz; framework değişirse yalnız bir bağdaştırıcı değişir.** Bu sınırlar, agent runtime kararı (D-040) hangi yönde çıkarsa çıksın geçerlidir; PoC-1'deki dört aday da bu sınırların arkasına takılır.

Kapsam ve ayrıntı için: [AI_ARCHITECTURE](AI_ARCHITECTURE.md), [AGENT_ARCHITECTURE](AGENT_ARCHITECTURE.md). Bu doküman onlarla çelişirse bu doküman geçerlidir.

## 1. Katmanlar ve bağımlılık yönü

```mermaid
flowchart TB
  subgraph Domain["İş modülleri - AI'dan habersiz"]
    MOD["CRM, iş yönetimi, belge yönetimi, ..."]
    MAN["Modül manifestleri<br/>entity, query, action, event, izin"]
  end
  subgraph Core["AI Core - bize ait, framework'süz"]
    REG["Tool kataloğu<br/>manifestlerden türetilir"]
    EXE["ToolExecutor<br/>yetki, politika, taint, idempotency, audit"]
    PA["ProposedAction yaşam döngüsü"]
    REC["Konuşma ve çalışma kayıtları<br/>PostgreSQL - tek doğruluk kaynağı"]
    CTX["Context politikası<br/>modele ne girebilir"]
    EVAL["Eval ve uyumluluk paketi"]
  end
  subgraph Ports["Portlar - bize ait arayüzler"]
    ARP["AgentRuntime"]
    MP["ModelPort"]
  end
  subgraph Adapters["Bağdaştırıcılar - değiştirilebilir"]
    A1["Süreç içi döngü bağdaştırıcısı<br/>ör. Vercel AI SDK"]
    A2["Harici runtime bağdaştırıcısı<br/>ör. Claude Agent SDK alt süreci"]
  end
  subgraph GW["Model Gateway - bize ait modül"]
    ROUTE["Yönlendirme politikası"]
    VAULT["Sağlayıcı anahtarları ve BYOK"]
    LEDGER["Bütçe ve kullanım defteri"]
    CAP["Sağlayıcı ve yetenek kataloğu"]
  end
  PROV["LLM sağlayıcıları ve aggregator'lar"]

  MOD --> MAN
  MAN --> REG
  EXE --> MOD
  ARP --> EXE
  A1 -.uygular.-> ARP
  A2 -.uygular.-> ARP
  A1 --> MP
  MP --> GW
  A2 -->|"uç nokta izni"| GW
  GW --> PROV
  A2 -->|"runtime kendi çağırır"| PROV
```

Bağımlılık kuralları:

1. **İş modülleri AI Core'u, runtime'ı ve modeli tanımaz.** Yalnız manifest dışa verirler. Bir modülün kodunda agent, prompt, model veya framework tipi bulunmaz.
2. **AI Core hiçbir agent framework'ünü import etmez.** Yalnız kendi portlarını tanır.
3. **Framework tipleri bağdaştırıcı sınırını geçmez.** Mesaj, araç çağrısı ve olay biçimleri bağdaştırıcıda bizim tiplerimize çevrilir.
4. **İş verisine giden tek yol ToolExecutor'dır.** Hangi runtime seçilirse seçilsin araç çağrısı aynı yetki, politika, idempotency ve audit yolundan geçer.
5. **Doğruluk kaynağı bizim veritabanımızdır.** Runtime'ın kendi oturum deposu varsa önbellektir; kaybolması veri kaybı sayılmaz.

Bu kurallar CI'da mekanik olarak denetlenir (paket bağımlılık kuralları): iş modülü paketleri AI paketlerine, AI Core paketi bağdaştırıcı paketlerine bağımlı olamaz.

## 2. Sorumluluk tablosu

| Sorumluluk | AI Core | AgentRuntime bağdaştırıcısı | ModelPort | Model Gateway |
|---|---|---|---|---|
| Hangi araçların var olduğu (katalog) | **Sahip** | Kullanır | — | — |
| Araç çağrısının yetkisi, politika, taint, onay | **Sahip** | Çağırır, karar veremez | — | — |
| İş action'ını çalıştırmak, audit yazmak | **Sahip** (ToolExecutor → modül) | — | — | — |
| `ProposedAction` durumları, "executed" kaydı | **Sahip** | Olayı iletir | — | — |
| Konuşma ve çalışma kaydı, devam ettirme verisi | **Sahip** | Bizim biçimimizde okur/yazar | — | — |
| Modele hangi verinin girebileceği (context politikası, connector veri politikaları) | **Sahip** | Uygular | — | — |
| Model ↔ araç döngüsünü sürmek, akış, paralel araç çağrısı | — | **Sahip** | — | — |
| Context sıkıştırma, alt ajan mekaniği | Politika | **Sahip** (mekanizma) | — | — |
| İptal, zaman aşımı, adım sınırı uygulaması | Sınırı belirler | **Sahip** (uygular) | — | — |
| Tek model çağrısının sözleşmesi (mesaj, araç şeması, yapılandırılmış çıktı, yetenek bayrakları) | — | Kullanır | **Sahip** | Uygular |
| Sağlayıcı ve model seçimi (tenant × ajan × görev) | Görev profilini verir | — | — | **Sahip** |
| Sağlayıcı anahtarları, BYOK, tenant başına ayrım | — | — | — | **Sahip** |
| Bütçe rezervasyonu ve kullanım defteri | Bütçeyi tanımlar | Kullanım olayını iletir | — | **Sahip** |
| Yedek sağlayıcıya geçiş, veri politikası (bölge, saklama) zorlaması | — | — | — | **Sahip** |
| Sağlayıcı ve yetenek kataloğu | — | — | — | **Sahip** |

"AI Core" bir framework değildir; ürünün güvenlik ve iş kurallarının AI tarafındaki yüzüdür. İçindeki her parça ürüne özgüdür (yetki, onay, audit, kayıt). Döngü, akış, sıkıştırma gibi genel mekanizmalar bağdaştırıcının arkasındaki kütüphaneye bırakılır.

## 3. Portlar

Aşağıdakiler arayüz taslağıdır, uygulama değildir.

```ts
// AgentRuntime: bir çalışmayı sürer, olay akışı döner. İş verisine dokunmaz.
interface AgentRuntime {
  run(spec: RunSpec, tools: ToolHandle[], signal: AbortSignal): AsyncIterable<RunEvent>;
  capabilities(): RuntimeCapabilities; // ör. subagents, compaction, parallelTools
}
// RunSpec: talimatlar, model profili, bütçe ve sınırlar, önceki kayıt referansı.
// ToolHandle: ad, şema ve çağrıldığında ToolExecutor'a giden bir fonksiyon.
// RunEvent: text, toolCallRequested, toolResult, usage, checkpoint, done, error.
```

```ts
// ModelPort: tek model çağrısı. Süreç içi çağıranlar kullanır.
interface ModelPort {
  generate(req: ModelRequest, signal: AbortSignal): Promise<ModelResponse>;
  stream(req: ModelRequest, signal: AbortSignal): AsyncIterable<ModelChunk>;
}
// ModelRequest bir "model profili" taşır (ör. "asistan-varsayılan"); somut sağlayıcı
// ve model kimliğini Model Gateway çözer.
```

```ts
// Model Gateway'in iki yüzü:
interface ModelGateway {
  port(ctx: TenantActor): ModelPort;                               // süreç içi çağrılar
  grantEndpoint(ctx: TenantActor, profile: string, cap: Budget): EndpointGrant; // harici runtime
  settle(grantId: string, usage: ProviderUsage): void;             // mutabakat
}
// EndpointGrant: taban URL, kısa ömürlü veya harcama sınırlı kimlik bilgisi, model eşlemesi.
```

`ModelPort`'un çağıranları yalnız agent döngüsü değildir: belge çıkarımı, hafıza fact çıkarımı, sınıflandırma ve eval puanlayıcıları da aynı portu kullanır. Bu çağrılar bir agent runtime gerektirmez.

## 4. İki runtime ailesi bu sınırlara nasıl takılır

| Konu | Süreç içi döngü (ör. Vercel AI SDK) | Harici runtime (ör. Claude Agent SDK) |
|---|---|---|
| Nerede çalışır | API veya worker sürecinin içinde | Oturum başına alt süreç |
| Araçlar | `ToolHandle`'lar doğrudan araç tanımı olur | `ToolHandle`'lar süreç içi bir MCP sunucusu olarak sunulur; runtime'ın yerleşik dosya, kabuk ve web araçları kapatılır |
| Model çağrısı | `ModelPort` üzerinden; her çağrı gateway'den geçer | Runtime kendi uç noktasını çağırır; gateway `EndpointGrant` verir |
| Ölçüm | Her çağrı defterde, çağrı anında | Runtime'ın maliyet alanı tahmindir. Doğru ölçüm sağlayıcının kullanım verisiyle mutabakat gerektirir (ör. çalışma başına harcama sınırlı anahtar) |
| Bütçe zorlaması | Çağrı öncesi rezervasyon | Kimlik bilgisindeki harcama sınırı ve adım sınırı |
| Durum | Bizim kayıtlarımız | Runtime yerel diske yazar; bizim kaydımız esas alınır, yerel durum önbellek sayılır |
| Yetki | ToolExecutor | ToolExecutor (MCP işleyicisi içinde). Runtime'ın izin sistemi ikinci hat olarak sıkı tutulur, tek başına güvenilmez |
| Sağlayıcı çeşitliliği | Gateway'in desteklediği her sağlayıcı | Anthropic biçiminde uç nokta sunan sağlayıcı veya gateway |

Harici runtime ailesinin iki mimari sonucu vardır ve PoC-1'de ölçülmelidir:

1. **Model çağrıları `ModelPort`'u atlar.** Yönlendirme, veri politikası ve ölçüm, çağrı anında değil izin verilirken ve sonradan mutabakatla uygulanır. Bu, faturalama doğruluğunu ve bütçe aşımı riskini etkiler.
2. **Araç dışı yetenekler kapatılmak zorundadır.** Yerleşik dosya ve kabuk araçları, ayar kaynakları ve çalışma dizini, tenant izolasyonu için kısıtlanır; kısıtın delinemediği test edilir.

## 5. Framework bağımsızlığı nasıl kanıtlanır

1. **Uyumluluk paketi.** PoC-1'in senaryo seti kalıcı bir `AgentRuntime` uyumluluk paketine dönüşür. Her bağdaştırıcı aynı paketi geçmek zorundadır.
2. **Değiştirme testi.** Bağdaştırıcı değiştirildiğinde iş modüllerinde ve AI Core'da değişen satır sayısı sıfır olmalıdır. Bu, PoC-1'in çıktılarından biridir.
3. **Bağımlılık denetimi.** CI, yasak import yönlerini reddeder (§1'deki kurallar).
4. **Kayıt taşınabilirliği.** Bir bağdaştırıcıyla başlamış konuşma, bizim kayıt biçimimizden diğeriyle sürdürülebilmelidir; sürdürülemiyorsa bunun nedeni belgelenir (ör. sağlayıcıya özgü thinking blokları).

## 6. Bilinçli olarak kapsam dışı

- Portlar "bütün sağlayıcıların ortak paydası" olmak zorunda değildir. Yetenek bayrakları (prompt caching, belge girişi, alıntı) portta görünür; bir yetenek yoksa çağıran bunu bilir ve davranışını seçer.
- Çoklu ajan orkestrasyonu için ayrı bir port tanımlanmaz. Alt ajan, runtime'ın bir yeteneğidir; iş düzeyindeki ajanlar arası devir, işlerin kuyruğa yazılmasıyla yapılır.
- Dayanıklı çalıştırma (çökme sonrası devam) `AgentRuntime`'ın değil, onu saran `AgentRunExecutor`'ın sorumluluğudur; ayrıntı [AGENT_ARCHITECTURE](AGENT_ARCHITECTURE.md).
