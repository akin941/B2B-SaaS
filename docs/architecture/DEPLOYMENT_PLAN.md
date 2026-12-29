# Deployment Plan — Hetzner Cloud, Docker Compose, Cloudflare

Durum: Accepted (owner, 2026-12-22; D-034, O-18) — Hetzner Cloud + Docker Compose + Cloudflare, kendi yönettiğimiz PostgreSQL

Owner'ın istediği başlangıç: Hetzner Cloud VPS, Docker Compose ve Cloudflare; AWS'ye taşınabilirlik korunacak; özel kurulum aynı container image'larını kullanacak. Bu doküman o başlangıcı değerlendirir ve somut bir plana çevirir. Kanıt ve kaynaklar: [`../research/notes/13-deployment-hetzner-cloudflare-aws.md`](../research/notes/13-deployment-hetzner-cloudflare-aws.md). Fiyatlar ve süreler tahmindir; hiçbir şey kurulmamış ve ölçülmemiştir.

## 1. Değerlendirme

Başlangıç tercihi uygun: maliyeti düşük, operasyonu sade ve mimarinin zorunlu kıldığı iki durum deposuyla (PostgreSQL ve S3-uyumlu depolama) örtüşüyor. Tek ciddi kayıt şudur:

> **Hetzner'de yönetilen PostgreSQL yok.** Veritabanının yedeği, anlık geri dönüşü (PITR), yükseltmesi ve izlenmesi bizim işimiz olur. Geri yükleme düzenli olarak prova edilmezse yedek var sayılmaz.

Tek insanın işlettiği bir sistemde (D-108) bu yük ancak otomasyonla taşınabilir: yedek doğrulaması ve geri yükleme provası betikle ve zamanlanmış olarak koşar, sonucu alarmla bildirilir; insan yalnız alarmı ve provanın sonucunu görür. Owner bu seçeneği kabul etti (O-18: A). Geri yükleme provasının sonucu pilot testinden önce gözden geçirilir; yük taşınamaz hâle gelirse yönetilen veritabanına geçiş seçeneği açık kalır.

## 2. Başlangıç topolojisi

```mermaid
flowchart TB
  U["Kullanıcılar"] --> CF["Cloudflare<br/>DNS, CDN, WAF, hız sınırı"]
  CF -->|"Tunnel - yalnız dışa bağlantı"| APPH
  subgraph HZ["Hetzner Cloud - Almanya"]
    subgraph APPH["Uygulama sunucusu"]
      CFD["cloudflared"] --> PX["Ters vekil"]
      PX --> API["api - mavi/yeşil"]
      WRK["worker"]
      MIG["migrate - tek seferlik"]
    end
    subgraph DBH["Veritabanı sunucusu - özel ağ"]
      PG[("PostgreSQL 18 + pgvector")]
      BK["Yedekleme aracı<br/>WAL arşivi ve PITR"]
    end
    OS[("Hetzner Object Storage<br/>uygulama dosyaları")]
  end
  API --> PG
  WRK --> PG
  API --> OS
  BK --> R1[("Yedek deposu 1<br/>Hetzner, farklı lokasyon")]
  BK --> R2[("Yedek deposu 2<br/>Hetzner dışı, AB")]
  API --> LLM["LLM sağlayıcıları ve dış API'ler"]
  WRK --> LLM
```

| Karar | Gerekçe |
|---|---|
| Geliştirme döneminde **tek küçük sunucu** vardır ve o staging'dir (yalnız sentetik veri). Üretim sunucusu pilot testinden önce kurulur; ilk ücretli müşteriyle birlikte uygulama ve veritabanı ayrılır | Gerçek veri V1 sonrasına kadar yok (D-110); müşterisiz dönemde ikinci sunucu gereksiz |
| Lokasyon Almanya (Nürnberg veya Falkenstein) | Hetzner'in Türkiye'de veya yakınında lokasyonu yok; en yakınları Almanya ve Finlandiya. Gecikme ölçülmedi |
| Girişte **Cloudflare Tunnel** | Sunucuda dışarıya açık port kalmaz |
| Yedek iki ayrı depoya, biri Hetzner dışında | Tek sağlayıcı ve hesap kilitlenmesi riski. Yedekler istemci tarafında şifrelenir |
| Uygulama dosyaları da ikinci bir sağlayıcıya günlük eşitlenir | Nesne depolama tek veri merkezindedir |
| Üretim kurulduktan sonra staging ayrı kalır | Canlıya çıkmadan önce aynı image'ın denenmesi |
| Altyapı ilk günden kod olarak (OpenTofu) | AWS'ye taşınmanın ve felaket kurtarmanın ön koşulu |

Tahmini aylık maliyet: önerilen iki sunuculu kurulum için yaklaşık 110–120 € ve Cloudflare Pro için 25 $. Karşılaştırılabilir bir AWS kurulumu için kaba tahmin 220–450 $. İkisi de varsayıma dayalı tahmindir.

## 3. Docker Compose ile üretim

**Bağlantı havuzlayıcı [Öneri].** V1 topolojisinde ayrı bir havuzlayıcı yoktur; uygulama kendi bağlantı havuzunu kullanır. Yine de tenant bağlamı transaction kapsamında kurulur ve CI'da transaction-mode havuzlayıcı arkasında test edilir; böylece ileride bir havuzlayıcı veya yönetilen veritabanı vekili eklemek kod değişikliği gerektirmez. A1-01 bunun kanıtını teslim eder: tenant bağlamı transaction-mode havuzlayıcıdan geçince korunur ve transaction'lar arasında sızmaz. Üretim için havuzlayıcı kararı ilk deployment göreviyle verilir.

Compose yeniden başlatma politikası, sağlık kontrolü ve kaynak sınırı verir; kesintisiz dağıtım, otomatik geri alma ve sır yönetimi vermez. Bunlar küçük betiklerle tamamlanır:

- **Kesintisiz dağıtım:** ters vekilin arkasında mavi/yeşil. Yeni sürüm ayağa kalkar, sağlık kontrolünü geçer, trafik çevrilir, eskisi kapanır.
- **Geri alma:** bir önceki image digest'ine dönmek tek komuttur; sunucuda son birkaç sürüm tutulur.
- **Migration:** dağıtımdan önce ayrı, tek seferlik bir adım. Yalnız geriye uyumlu (expand/contract) migration; böylece eski ve yeni sürüm aynı şemayla çalışabilir ve geri alma mümkün kalır.
- **Image:** bir kez build edilir, imzalanır, SBOM üretilir; staging'den canlıya digest ile ilerler. Yeniden build edilmez.
- **Uzun yaşayan bağlantılar:** dağıtım sırasında akış bağlantıları kopar; istemci yeniden bağlanmayı ve kaldığı yerden sürmeyi destekler.

İkinci sunucu veya bir orkestratör ancak şu sinyallerle gündeme gelir: taahhüt edilen kesinti süresi tek sunucunun sağlayabildiğinin altına iner, CPU sürekli yüksek seyreder veya ajan worker'ları ayrı ölçeklenmek zorunda kalır.

## 4. Cloudflare: uygulamayı etkileyen sınırlar

| Sınır | Değer | Tasarım sonucu |
|---|---|---|
| İstek gövdesi | Free ve Pro'da 100 MB | Büyük dosyalar uygulama üzerinden değil, ön imzalı URL ile doğrudan nesne depolamaya yüklenir |
| Vekil okuma zaman aşımı | 125 saniye; yalnız Enterprise'da değiştirilebilir | AI akış yanıtlarında (SSE) 15–30 saniyede bir heartbeat; uzun işler senkron uç nokta yerine iş + akış olarak tasarlanır |
| Tunnel arabelleği | Yanıtlar varsayılan olarak arabelleğe alınır; akış için doğru içerik türü gerekir (doğrulanmadı) | Akış yolu gerçek bir zone üzerinde test edilir |
| WAF | Sohbet gövdelerindeki kod, SQL ve HTML yanlış alarm üretebilir | Sohbet ve yükleme yollarında kurallar önce kayıt modunda açılır |
| Veri yerelliği | Bölgesel işleme yalnız Enterprise'da, ücretli | Free ve Pro'da Cloudflare isteği açık görür: **alt işleyen listesine girer** ve KVKK/GDPR belgelerinde yer alır |

Heartbeat'in zaman aşımı sayacını sıfırladığı belgedeki tanımdan çıkarımdır; M1'de küçük bir denemeyle doğrulanmalıdır.

## 5. AWS'ye taşınabilirlik

Taşınmayı ucuz tutan kurallar, ilk günden uygulanır:

1. **Ortam farkı yalnız konfigürasyondadır.** Image ortamdan bağımsızdır; arayüz ayarları build sırasında gömülmez, çalışma zamanında okunur.
2. **Yalnız S3 API'sinin ortak alt kümesi kullanılır:** yazma, okuma, silme, listeleme, parçalı yükleme, ön imzalı URL. Sağlayıcıya özgü özelliklere bağımlılık yok.
3. **Sunucu diskinde kalıcı durum yok.** Kalıcı olan yalnız PostgreSQL ve nesne depolamadır.
4. **Domain kodunda sağlayıcı SDK'sı yok.** Depolama, sırlar, e-posta ve model çağrısı portların arkasındadır.
5. **Standart PostgreSQL.** Süper kullanıcı yetkisine veya yönetilen servislerde bulunmayan bir eklentiye bağımlılık yok. pgvector'de yalnız yönetilen servislerin sunduğu sürümde de bulunan özellikler kullanılır: araştırma günü pgvector 1.0.0 çıkmıştı, RDS ve Aurora ise 0.8 serisini listeliyordu.
6. **Altyapı kod olarak**, sağlayıcı modülleri ayrı.
7. **Bir kez build, digest ile ilerletme;** birincil mimari linux/amd64.

| Bileşen | Başlangıç | AWS karşılığı |
|---|---|---|
| Uygulama ve worker | Hetzner VPS + Compose | ECS (Fargate veya EC2) |
| Veritabanı | Kendi yönettiğimiz PostgreSQL | RDS veya Aurora PostgreSQL |
| Nesne depolama | Hetzner Object Storage | S3 |
| Kuyruk ve olaylar | PostgreSQL içinde | Değişmez |
| Sırlar | Dosya tabanlı | Secrets Manager |
| Giriş ve koruma | Cloudflare | Cloudflare kalabilir veya ALB + CloudFront + WAF |

Yine de farklı kalacaklar: kimlik ve yetki modeli (IAM), ağ yapısı, yönetilen yedekleme ve maliyet. AWS'nin İstanbul Local Zone'u var; ancak orada hangi servislerin sunulduğu AWS sayfalarında çelişkili, varsayılmamalı.

## 6. Özel kurulum: aynı image'lar

Özel kurulum ayrı bir ürün veya ayrı bir build değildir; aynı imzalı image'ların farklı konfigürasyonla çalışmasıdır.

| Konu | Plan |
|---|---|
| Sürüm paketi | Compose dosyası, image digest listesi, ortam şablonu ve `install`, `upgrade`, `backup`, `restore`, `doctor` betikleri |
| Teslim | Müşteriye özel salt-okunur registry erişimi veya imzalı çevrimdışı paket |
| Güncelleme | Müşteri tetikler; otomatik çekme yok; yükseltme öncesi yedek zorunlu; atlanabilecek sürüm aralığı tanımlı |
| Sırlar | İlk kurulumda üretilir; varsayılan parola yok; şifreleme anahtarının müşteri tarafından yedeklenmesi belgelenir |
| Nesne depolama | Tercihen müşterinin S3-uyumlu deposu. Paket içi sunucu gerekirse aday ayrıca değerlendirilir (MinIO'nun deposu arşivlendi) |
| TLS | Müşteri sertifikası, kurum içi CA veya ACME; üçü de desteklenir |
| Yedek sorumluluğu | Biz işletiyorsak biz; müşteri altyapısındaysa müşteri saklar ve test eder, biz betik ve kılavuz veririz. Sözleşmede açıkça yazılır |
| Destek penceresi | Güncel ve bir önceki sürüm (ayrıntı O-05) |
| Telemetri | Varsayılan kapalı; açılırsa yalnız sürüm, sağlık ve sayaçlar; içerik yok |

**Özel kurulumda varsayılmayacaklar:** Cloudflare; Hetzner'e özgü servisler; yapılandırılan LLM ve API uç noktaları dışında internet erişimi; bizim sunucuya erişimimiz; herkese açık alan adı. Cloudflare yokken kaybolan her işlevin uygulama içinde karşılığı bulunur: hız sınırı uygulamada, TLS ters vekilde, istemci IP'si yapılandırılabilir güvenilir vekil listesinden okunur; domain kodu Cloudflare başlıklarını okumaz.

## 7. Gerçek veriden önce yapılacaklar

Geliştirme boyunca sistemde yalnız sentetik veri bulunur (D-110); bu yüzden aşağıdakiler ilk günün değil, pilot testinden önceki dönemin işleridir (yol haritasında C6 artımı ve pilot testi kapıları). Staging'de otomatik deploy ve rollback ise ilk artımdan itibaren vardır.

| Alan | Yapılacak |
|---|---|
| Yedek | Sürekli WAL arşivi; "son başarılı yedeğin yaşı" alarmı; Hetzner dışı kopya |
| Geri yükleme provası | Boş sunucuya anlık geri dönüş ve duman testi; süre kaydedilir (gerçek RTO budur). M3 kabul kapısıdır |
| İzleme | Dışarıdan erişilebilirlik ve yapay akış testi; disk, bellek, kuyruk yaşı, 5xx oranı; zamanlanmış işlerin çalıştığını doğrulayan ölü adam anahtarı |
| Erişim | Bütün hesaplarda MFA; SSH yalnız Tunnel/Access üzerinden. Pilotta ikinci erişim sahibi yoktur; yerine güvenli kip, bildirim ve kurtarma mekanizmaları vardır (D-109). İkinci erişim sahibi kararı M4 öncesi yeniden açılır |
| Olay kılavuzu | Sunucu çöktü, veritabanı bozuldu, yanlış silme, disk doldu, Cloudflare kesintisi, Hetzner hesabı kilitlendi, sır sızdı |
| Uyum | Hetzner, Cloudflare ve LLM sağlayıcılarıyla veri işleme sözleşmeleri; alt işleyen listesi |

## 8. Tek hata noktaları ve kaldırma tetikleyicileri

| Tek hata noktası | Kaldırma yolu | Ne zaman |
|---|---|---|
| Veritabanı sunucusu | Akış replikasyonlu yedek sunucu | Bir saatin altında kesinti taahhüdü veya ilk kritik müşteri |
| Uygulama sunucusu | İkinci uygulama sunucusu | 15 dakikanın altında taahhüt veya sürekli yüksek CPU |
| Tek lokasyon | Başka lokasyonda kodla ayağa kaldırılabilen ortam | Sözleşmede felaket kurtarma maddesi |
| Nesne depolama | İkinci sağlayıcıya eşitleme | Pilot testinden önce |
| Hetzner hesabı | Hetzner dışı yedek ve AWS'de prova edilmiş altyapı kodu | Yedek ilk günden |
| Cloudflare | Yalnız DNS'e dönüş kılavuzu | Pilot testinden önce |
| Tek kişi (D-108 gereği kalıcı durum) | Güvenli kip (ajanları durdurur, yazmayı kapatır), bildirim ve kurtarma mekanizmaları (D-109); yazılı kılavuzlar; otomatik yedek doğrulaması | Pilot testinden önce; ikinci erişim sahibi M4 öncesi yeniden ele alınır |
| LLM sağlayıcısı | İkinci sağlayıcı (`ModelPort`) | Müşteriye hizmet taahhüdü verildiğinde |

## 9. Büyüme yolu

| Aşama | Topoloji | Geçiş sinyali |
|---|---|---|
| 0 Geliştirme ve pilot | Tek sunucu; yedek yine sunucu dışında | İlk ücretli müşteri |
| 1 Başlangıç üretimi | Uygulama ve veritabanı ayrı | Kesinti/veri kaybı taahhüdü, CPU veya disk baskısı |
| 2 Yedekli | Veritabanı yedeği; ardından ikinci uygulama sunucusu | Kurumsal sözleşme |
| 3a İkinci lokasyon | Hetzner'in başka lokasyonunda felaket kurtarma | Hetzner'de kalmak yeterliyse |
| 3b AWS | Frankfurt'ta ECS, RDS ve S3; Cloudflare kalabilir | Müşteri şartı, veritabanını işletemez hâle gelmek veya otomatik ölçekleme ihtiyacı |

## 10. Doğrulanamayanlar

- Seçilen sunucu tiplerinin bugün sipariş edilebilirliği ve hesap limitleri (ucuz seriler araştırma günü "kullanılamıyor" görünüyordu).
- Türkiye'den Almanya'daki lokasyonlara gecikme.
- Akış yanıtlarının Cloudflare Tunnel arkasındaki davranışı.
- Hetzner ve Cloudflare'in KVKK standart sözleşmesi imzalayıp imzalamayacağı; hukuk danışmanlığı gerekir.
- AWS fiyat tahminleri ve İstanbul Local Zone'daki servisler.
- Yedekleme aracının seçimi: aday pgBackRest, ancak 2026'da bir bakımsızlık duyurusu ve ardından sponsorlu devam yaşadı; alternatifleriyle birlikte M3 öncesi değerlendirilmeli.
