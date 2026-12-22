# ADR-0010 — Çekirdeğin şekli (domain keşfi sonucu)

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-110, D-107, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [PRD](../../product/PRD.md), [DOMAIN_MODEL](../../data/DOMAIN_MODEL.md), [DELIVERY_ROADMAP](../../roadmap/DELIVERY_ROADMAP.md) §3

## Bağlam

PRD ve domain modelinin kesinleşmesi için kısa bir domain keşfi yapıldı. Owner dört çekirdek sorusunda önerilen seçenekleri kabul etti. Pilot zamanlaması ve veri taşımada öneriden ayrıldı: pilot şirket geliştirme sırasında platformu kullanmayacak, veri taşınmayacak.

## Karar

- **CRM:** firma, kişi ve firmalar arasında türü olan ilişkiler; çok seviyeli yapılar; ilişki türleri konfigürasyondur.
- **İş yönetimi:** proje ve görev; kontrol listeleri, ekip, son tarih. Dönemsel iş, şablondan tekrar eden projedir.
- **Belge yönetimi:** belge talebi listesi çekirdekte genel yetenektir; projeye veya firmaya bağlanır; durumlar "istendi, geldi, uygulanamaz"; hangi belgelerin isteneceği pack şablonundan gelir.
- **İnceleme:** çekirdekte yalnız genel inceleme ve onay adımı ile notlar. Bulgu ve risk işareti çekirdek kaydı değildir; pack konfigürasyonudur (özel alan, etiket, kontrol listesi maddesi).
- **Terminoloji:** çekirdek nötr adlar kullanır; sektör dili pack'te etikettir (profesyonel hizmetler pack'i projeye "iş dosyası" der).
- **Dış kullanıcı:** M3'te, sınırlı: yalnız kendi firmasının belge taleplerini görür ve belge yükler.
- **Pilot:** geliştirme sırasında kullanım yok; V1 tamamlanınca pilot şirket kendi verisiyle test eder; boş başlanır.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Geliştirme sırasında erken iç kullanım | Owner: pilot şirket mevcut uygulamasıyla çalışmaya devam eder |
| Mevcut veriyi içe aktarma | Pilot boş başlar; CSV/Excel içe aktarma M4'tedir |

## Sonuçlar

- Kolaylaşan: çekirdek başka sektörlerde yeniden kullanılabilir; taşıma aracı yazılmaz.
- Kabul edilen risk: gerçek kullanıcı geri bildirimi V1 sonuna kalır; yanlış yöne gitme riski büyür.
- Azaltma: her kilometre taşı sonunda owner sentetik veriyle senaryoyu kendisi dener; pilot şirketten bir kullanıcının da denemesi önerilir (öneri).
- Yeniden bakılacak: M2 kabul kapısında pack kaldırıldığında çekirdek nötr adlarla çalışır ve yeniden uygulamada veri kaybı sıfırdır.

## Uygulama notları

- Domain modelindeki adlar: `Account`, `Contact`, `Project`, `Task`, `Document`, `DocumentRequestList`, `DocumentRequest` (`requested`, `received`, `not_applicable`), `Review`. Fiziksel adlandırma M1'de belirlenir.
- "Eksik" ayrı bir durum değildir: son tarihi geçmiş `requested` kayıttır.
- M1: CRM (A3), proje ve görev (A4). Belge talepleri ve inceleme M2'dedir.
- Dış kullanıcı kapsamı tenant içi bir ayrımdır; RLS'in tenant koşulu bunu sağlamaz, ayrı sızıntı testi gerekir (C4).
