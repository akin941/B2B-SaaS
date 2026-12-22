# ADR-0023 — Otonom geliştirme işleyişi

- Durum: Accepted
- Tarih: 2026-12-22
- Karar veren: owner
- İlgili: D-112, [DECISION_REVIEW](../../architecture/DECISION_REVIEW.md), [DEVELOPMENT_WORKFLOW](../../process/DEVELOPMENT_WORKFLOW.md) §0.1, [M1_BACKLOG](../../roadmap/M1_BACKLOG.md)

## Bağlam

Tek insanlı modelde (D-108) görev veya PR başına onay darboğazdır. Owner M1 backlog'unu on koşulla onayladı. Tek GitHub hesabı olduğundan PR'ı açan kimlik kendi PR'ını onaylayamaz.

## Karar

1. Geliştirme otonom yürür; görev veya PR başına onay beklenmez.
2. Uygulama, test ve bağımsız kod incelemesi farklı ajanlardadır.
3. Standart değişiklikler CI ve bağımsız inceleme geçince otomatik birleşir; dal temizliği ve `main` senkronu otomatiktir.
4. Tenancy, yetkilendirme, migration, sır yönetimi, CI güvenlik kapıları ve üretim değişikliklerinde ayrı inceleme ve onay korunur.
5. İnsan incelemesi artım bazında gruplanır; önemli kararlar, riskler ve kanıtlar sunulur.
6. Sahte bağımsız onay veya kapıyı aşan çözüm kurulmaz.
7. OpenRouter ertelenir; sağlayıcı bağımsızlığı ve adapter mimarisi korunur, uyumluluk doğrulanmış sayılmaz.
8. Runtime PoC'si ayrı Anthropic workspace'i ve API anahtarıyla koşar; bakiye ve sınır doğrulanır, bütçe aşılmaz.
9. Hetzner ve Cloudflare yalnız gerçekten deployment gerektiğinde devreye alınır; yerel geliştirme bunlara bağlı değildir.
10. İlk üç artım sonunda hız, CI süreleri, ajan performansı ve insan müdahalesi raporlanır.

**İki dal, iki kapı:** görev PR'ları `next` dalına birleşir: `gate` yeşil ve bağımsız inceleme engelsiz ise koordinatör birleştirir. *Kritik yol* (tenancy ve RLS, yetkilendirme, migration ve DB rolleri, sır yönetimi, CI kapıları ve seçim betiği, dal koruması ve depo ayarları, üretim ve deployment) dosya yoluna göre otomatik sınıflandırılır; kritik görev PR'ı `next`'e girmeden önce ayrı bir kritik incelemeden geçer. `main` owner'ın onayladığı durumdur: artım sonunda `next` → `main` terfi PR'ı kanıt paketiyle sunulur; kritik yola dokunan terfi, owner'ın `owner-approved` etiketi olmadan birleşemez (`promotion-guard`). Gerekçe: M1'de görevlerin çoğu kritik yola dokunur ve birbirine bağımlıdır; her biri owner'ı bekleseydi geliştirme dururdu.

## Değerlendirilen seçenekler

| Seçenek | Neden seçilmedi |
|---|---|
| Her PR'da insan onayı | Tek insanın dikkati darboğaz olur |
| Tam otonom | Kritik alanlarda risk |

## Sonuçlar

- Tek hesabın dürüst sınırı: GitHub "zorunlu onay" kuralı kullanılmaz. `promotion-guard` yanlışlıkla birleşmeyi teknik olarak engeller; kasıtlı aşmayı engelleyemez, çünkü ajanlar owner'la aynı hesapla çalışır. `owner-approved` etiketini yalnız owner koyar.
- Ajan incelemesi açıkça "ajan incelemesi" olarak kaydedilir; insan onayı sayılmaz.
- İkinci hesap veya GitHub App kimliği eklenirse teknik zorlamaya çevrilir.

## Uygulama notları

- Test atlanmaz veya zayıflatılmaz; bir değişiklik geçebilmek için kapıyı zayıflatamaz veya gevşetemez (kural kaldırmak, kendine istisna eklemek, eşik düşürmek); korumalı dala doğrudan push yoktur.
- Kapıyı onu gerektiren görevle birlikte eklemek veya genişletmek (yeni kontrol ve işi; yeni tablonun migration'ı ile allowlist'e eklenmesi) olağandır. Kapı dosyasındaki her değişiklik kritik yolda kalır.
