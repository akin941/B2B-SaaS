/** Turkish texts. The keys of this catalogue are the keys of every other one. */
export const tr = {
  'app.name': 'AI Business OS',

  'language.label': 'Dil',
  'language.tr': 'Türkçe',
  'language.en': 'English',

  'common.skipToContent': 'İçeriğe geç',
  'common.loading': 'Yükleniyor…',
  'common.slow': 'Bu işlem beklenenden uzun sürüyor. Lütfen bekleyin.',
  'common.retry': 'Yeniden dene',
  'common.offline': 'İnternet bağlantısı yok gibi görünüyor.',
  'common.signOut': 'Çıkış yap',
  'common.signingOut': 'Çıkış yapılıyor…',

  'signIn.title': 'Giriş yap',
  'signIn.intro': 'Devam etmek için hesabınıza giriş yapın.',
  'signIn.email': 'E-posta adresi',
  'signIn.password': 'Parola',
  'signIn.showPassword': 'Göster',
  'signIn.hidePassword': 'Gizle',
  'signIn.showPasswordLabel': 'Parolayı göster',
  'signIn.hidePasswordLabel': 'Parolayı gizle',
  'signIn.submit': 'Giriş yap',
  'signIn.submitting': 'Giriş yapılıyor…',
  'signIn.help': 'Hesabınız yoksa yöneticinize başvurun.',
  'signIn.expired': 'Oturumunuz sona erdi. Lütfen yeniden giriş yapın.',
  'signIn.failedTitle': 'Giriş yapılamadı',
  'signIn.failed':
    'E-posta adresinizi ve parolanızı kontrol edin. Art arda birçok deneme yaptıysanız bir süre bekleyip yeniden deneyin.',
  'signIn.emailMissing': 'E-posta adresinizi yazın.',
  'signIn.passwordMissing': 'Parolanızı yazın.',

  'tenant.title': 'Çalışma alanı seçin',
  'tenant.memberships': {
    one: '{count} çalışma alanında üyeliğiniz var.',
    other: '{count} çalışma alanında üyeliğiniz var. Hangisinde çalışacağınızı seçin.',
  },
  'tenant.current': 'Şu an açık',
  'tenant.switching': 'Çalışma alanı açılıyor…',
  'tenant.back': 'Ana sayfaya dön',
  'tenant.signedInAs': '{email} hesabıyla giriş yaptınız.',
  'tenant.noneTitle': 'Çalışma alanınız yok',
  'tenant.none':
    'Hesabınız henüz bir çalışma alanına bağlı değil. Yöneticinizden sizi eklemesini isteyin.',
  'tenant.checkAgain': 'Yeniden kontrol et',
  'tenant.checking': 'Kontrol ediliyor…',
  'tenant.stillNone': 'Henüz bir çalışma alanına eklenmediniz.',

  'shell.navigation': 'Ana menü',
  'shell.workspace': 'Çalışma alanı',
  'shell.switchWorkspace': 'Değiştir',
  'shell.switchWorkspaceLabel': 'Çalışma alanını değiştir',
  'shell.account': 'Hesap menüsü: {name}',

  'nav.home': 'Ana sayfa',

  'home.title': 'Ana sayfa',
  'home.welcome': 'Hoş geldiniz, {name}.',
  'home.workspace': 'Çalışma alanı bilgileri',
  'home.name': 'Ad',
  'home.slug': 'Kısa ad',
  'home.locale': 'Varsayılan dil',
  'home.note': 'Bu sürümde yalnızca çalışma alanınızın temel bilgileri gösterilir.',

  'notFound.title': 'Sayfa bulunamadı',
  'notFound.body': 'Aradığınız adreste bir sayfa yok. Adresi kontrol edin veya ana sayfaya dönün.',
  'notFound.home': 'Ana sayfaya git',

  'unreachable.title': 'Sunucuya ulaşılamıyor',

  'crash.title': 'Beklenmeyen bir sorun oluştu',
  'crash.body': 'Sayfa gösterilemedi. Sayfayı yeniden yükleyin.',
  'crash.reload': 'Sayfayı yeniden yükle',

  'config.title': 'Uygulama açılamadı',
  'config.missing': 'Yapılandırma dosyası (config.json) okunamadı. Sistem yöneticinize bildirin.',
  'config.invalid': 'Yapılandırma dosyası (config.json) geçersiz. Sistem yöneticinize bildirin.',

  'error.network': 'Sunucuya ulaşılamadı. İnternet bağlantınızı kontrol edip yeniden deneyin.',
  'error.schema': 'Sunucudan beklenmeyen bir yanıt geldi. Sayfayı yeniden yükleyin.',
  'error.unknown': 'Beklenmeyen bir hata oluştu. Destek için istek numarası: {requestId}',
  'error.VALIDATION_FAILED': 'Gönderilen bilgiler kabul edilmedi. Alanları kontrol edin.',
  'error.UNAUTHENTICATED': 'Oturumunuz sona erdi. Lütfen yeniden giriş yapın.',
  'error.FORBIDDEN': 'Bu işlem için yetkiniz yok.',
  'error.NOT_FOUND': 'Aradığınız kayıt bulunamadı.',
  'error.CONFLICT': 'İşlem, kaydın şu anki durumuyla çakışıyor. Sayfayı yeniden yükleyin.',
  'error.VERSION_CONFLICT':
    'Kayıt bu sırada başkası tarafından değiştirildi. Sayfayı yeniden yükleyin.',
  'error.IDEMPOTENCY_MISMATCH': 'İşlem tamamlanamadı. Sayfayı yeniden yükleyip tekrar deneyin.',
  'error.RATE_LIMITED': 'Kısa sürede çok fazla istek gönderildi. Biraz bekleyip yeniden deneyin.',
  'error.rateLimitedFor': {
    one: 'Kısa sürede çok fazla istek gönderildi. {count} saniye sonra yeniden deneyin.',
    other: 'Kısa sürede çok fazla istek gönderildi. {count} saniye sonra yeniden deneyin.',
  },
  'error.UNAVAILABLE': 'Hizmet şu anda yanıt veremiyor. Biraz sonra yeniden deneyin.',
  'error.INTERNAL': 'Sunucuda bir hata oluştu. Destek için istek numarası: {requestId}',
} as const;
