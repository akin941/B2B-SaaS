# PoC-1, kol D1: Vercel AI SDK döngüsü

Atılacak kod. `createD1Runtime(options)` bir `AgentRuntime` döndürür; SDK'yı yalnız bu paket içe aktarır. Yeniden deneme, maliyet ve bekletme kuralları `src/runtime.ts` başındadır.

## Kullanım ve maliyet bildirimi

- Tamamlanan her model cevabı için bir `usage` olayı, `costUsd` ile.
- Kesilen cevapta (iptal, süre, akış hatası) `usage` olayında **`costUsd` yoktur**: sayılar o ana kadar duyulandır (hiç duyulmadıysa sıfır). **Böyle bir koşunun maliyeti bir alt sınırdır**; sıfır "kullanılmadı" demek değildir ve bütçe hesabı bunu eksik sayar. Port'ta "bilinmiyor" işareti yoktur.
- Reddedilen ya da yinelenen istekler kullanım bildirmez.

## Bilinen sınırlar (çağrı kimliği)

- İki kez biten cevap aracı bir kez çalıştırır ve koşu hatayla biter; model o sonucu hiç almaz.
- Aynı kimlik bilinmeyen bir araç ve bizim bir aracımız için kullanılırsa kayıt `unknown_tool` der, oysa bizim aracımız çalışmıştır.
- Devam ettirilen koşu, geçmişteki kimlikleri denetlemez.

## Test

`pnpm --filter @aibos/poc-runtime-d1 test` (veritabanısız). Senaryolar `*.db.test.ts` dosyasındadır ve `pnpm test:db` ile koşar. Yalnız sahte modelle; canlı model çağrılmaz.
