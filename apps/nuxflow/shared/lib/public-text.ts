// The words NuxFlow itself puts on public pages (not the site's own content), in each of the
// site languages (SITE_LANGUAGES). A page under /es/… shows the Spanish set; a language not
// listed here falls back to English. `{n}` / `{q}` are filled in by the caller.
// Import-free: used by the app's pages and components through usePublicText().

export const PUBLIC_TEXT_EN = {
  minRead: '{n} min read',
  listen: 'Listen to this article',
  onThisPage: 'On this page',
  share: 'Share:',
  copyLink: 'Copy link',
  copied: 'Copied!',
  playEpisode: 'Play episode',
  pageNotFound: 'Page not found',
  pageRemoved: 'This page has been removed',
  somethingWrong: 'Something went wrong',
  goHome: 'Go home',
  blog: 'Blog',
  blogPage: 'Blog — page {n}',
  readMore: 'Read more →',
  noPosts: 'No posts published yet.',
  previous: 'Previous',
  next: 'Next',
  search: 'Search',
  searchPlaceholder: 'Search…',
  searchFailed: 'Something went wrong running that search. Please try again.',
  noMatches: 'No exact matches for “{q}”.',
  related: 'You might be looking for',
  lookingRelated: 'Looking for related content…',
  passwordProtected: 'This page is password protected. Enter the password to view it.',
  password: 'Password',
  viewPage: 'View page',
  showPassword: 'Show password',
  hidePassword: 'Hide password',
  skipToContent: 'Skip to content',
  mainMenu: 'Main menu',
  footerMenu: 'Footer menu',
  sideMenu: 'Side menu',
  openMenu: 'Open menu',
  closeMenu: 'Close menu',
  chooseLanguage: 'Choose language',
  submenu: '{label} submenu',
  updated: 'Updated {date}',
  cookieSettings: 'Cookie settings',
  visitorStats: 'Visitor statistics',
  visitorStatsInfo: 'We count visits to improve this site. It uses no cookies and doesn’t identify you.',
  saveChoices: 'Save choices',
  close: 'Close',
}

export type PublicTextKey = keyof typeof PUBLIC_TEXT_EN
type PublicText = Record<PublicTextKey, string>

const TEXT: Record<string, PublicText> = {
  en: PUBLIC_TEXT_EN,
  es: {
    minRead: '{n} min de lectura', listen: 'Escuchar este artículo', onThisPage: 'En esta página', share: 'Compartir:', copyLink: 'Copiar enlace', copied: '¡Copiado!', playEpisode: 'Reproducir episodio',
    pageNotFound: 'Página no encontrada', pageRemoved: 'Esta página se ha eliminado', somethingWrong: 'Algo salió mal', goHome: 'Ir al inicio',
    blog: 'Blog', blogPage: 'Blog — página {n}', readMore: 'Leer más →', noPosts: 'Todavía no hay publicaciones.', previous: 'Anterior', next: 'Siguiente',
    search: 'Buscar', searchPlaceholder: 'Buscar…', searchFailed: 'Algo salió mal al buscar. Inténtalo de nuevo.', noMatches: 'No hay resultados exactos para «{q}».', related: 'Quizás buscas', lookingRelated: 'Buscando contenido relacionado…',
    passwordProtected: 'Esta página está protegida con contraseña. Introduce la contraseña para verla.', password: 'Contraseña', viewPage: 'Ver página', showPassword: 'Mostrar contraseña', hidePassword: 'Ocultar contraseña', skipToContent: 'Saltar al contenido',
    mainMenu: 'Menú principal', footerMenu: 'Menú del pie de página', sideMenu: 'Menú lateral', openMenu: 'Abrir menú', closeMenu: 'Cerrar menú', chooseLanguage: 'Elegir idioma', submenu: 'Submenú de {label}', updated: 'Actualizado el {date}',
    cookieSettings: 'Configuración de cookies', visitorStats: 'Estadísticas de visitas', visitorStatsInfo: 'Contamos las visitas para mejorar este sitio. No usa cookies y no te identifica.', saveChoices: 'Guardar opciones', close: 'Cerrar',
  },
  fr: {
    minRead: '{n} min de lecture', listen: 'Écouter cet article', onThisPage: 'Sur cette page', share: 'Partager :', copyLink: 'Copier le lien', copied: 'Copié !', playEpisode: 'Écouter l’épisode',
    pageNotFound: 'Page introuvable', pageRemoved: 'Cette page a été supprimée', somethingWrong: 'Une erreur s’est produite', goHome: 'Retour à l’accueil',
    blog: 'Blog', blogPage: 'Blog — page {n}', readMore: 'Lire la suite →', noPosts: 'Aucun article publié pour le moment.', previous: 'Précédent', next: 'Suivant',
    search: 'Rechercher', searchPlaceholder: 'Rechercher…', searchFailed: 'La recherche a échoué. Veuillez réessayer.', noMatches: 'Aucun résultat exact pour « {q} ».', related: 'Vous cherchez peut-être', lookingRelated: 'Recherche de contenus proches…',
    passwordProtected: 'Cette page est protégée par un mot de passe. Saisissez-le pour la voir.', password: 'Mot de passe', viewPage: 'Voir la page', showPassword: 'Afficher le mot de passe', hidePassword: 'Masquer le mot de passe', skipToContent: 'Aller au contenu',
    mainMenu: 'Menu principal', footerMenu: 'Menu du pied de page', sideMenu: 'Menu latéral', openMenu: 'Ouvrir le menu', closeMenu: 'Fermer le menu', chooseLanguage: 'Choisir la langue', submenu: 'Sous-menu {label}', updated: 'Mis à jour le {date}',
    cookieSettings: 'Paramètres des cookies', visitorStats: 'Statistiques de visite', visitorStatsInfo: 'Nous comptons les visites pour améliorer ce site. Sans cookies, et sans vous identifier.', saveChoices: 'Enregistrer mes choix', close: 'Fermer',
  },
  de: {
    minRead: '{n} Min. Lesezeit', listen: 'Artikel anhören', onThisPage: 'Auf dieser Seite', share: 'Teilen:', copyLink: 'Link kopieren', copied: 'Kopiert!', playEpisode: 'Folge abspielen',
    pageNotFound: 'Seite nicht gefunden', pageRemoved: 'Diese Seite wurde entfernt', somethingWrong: 'Etwas ist schiefgelaufen', goHome: 'Zur Startseite',
    blog: 'Blog', blogPage: 'Blog — Seite {n}', readMore: 'Weiterlesen →', noPosts: 'Noch keine Beiträge veröffentlicht.', previous: 'Zurück', next: 'Weiter',
    search: 'Suchen', searchPlaceholder: 'Suchen…', searchFailed: 'Bei der Suche ist etwas schiefgelaufen. Bitte versuchen Sie es erneut.', noMatches: 'Keine genauen Treffer für „{q}“.', related: 'Vielleicht suchen Sie', lookingRelated: 'Ähnliche Inhalte werden gesucht…',
    passwordProtected: 'Diese Seite ist passwortgeschützt. Geben Sie das Passwort ein, um sie anzusehen.', password: 'Passwort', viewPage: 'Seite ansehen', showPassword: 'Passwort anzeigen', hidePassword: 'Passwort verbergen', skipToContent: 'Zum Inhalt springen',
    mainMenu: 'Hauptmenü', footerMenu: 'Fußzeilenmenü', sideMenu: 'Seitenmenü', openMenu: 'Menü öffnen', closeMenu: 'Menü schließen', chooseLanguage: 'Sprache wählen', submenu: 'Untermenü {label}', updated: 'Aktualisiert am {date}',
    cookieSettings: 'Cookie-Einstellungen', visitorStats: 'Besucherstatistik', visitorStatsInfo: 'Wir zählen Seitenaufrufe, um diese Website zu verbessern. Ohne Cookies und ohne dich zu identifizieren.', saveChoices: 'Auswahl speichern', close: 'Schließen',
  },
  it: {
    minRead: '{n} min di lettura', listen: 'Ascolta questo articolo', onThisPage: 'In questa pagina', share: 'Condividi:', copyLink: 'Copia link', copied: 'Copiato!', playEpisode: 'Riproduci episodio',
    pageNotFound: 'Pagina non trovata', pageRemoved: 'Questa pagina è stata rimossa', somethingWrong: 'Qualcosa è andato storto', goHome: 'Torna alla home',
    blog: 'Blog', blogPage: 'Blog — pagina {n}', readMore: 'Continua a leggere →', noPosts: 'Ancora nessun articolo pubblicato.', previous: 'Precedente', next: 'Successivo',
    search: 'Cerca', searchPlaceholder: 'Cerca…', searchFailed: 'Qualcosa è andato storto durante la ricerca. Riprova.', noMatches: 'Nessun risultato esatto per «{q}».', related: 'Forse cercavi', lookingRelated: 'Ricerca di contenuti correlati…',
    passwordProtected: 'Questa pagina è protetta da password. Inserisci la password per vederla.', password: 'Password', viewPage: 'Vedi la pagina', showPassword: 'Mostra password', hidePassword: 'Nascondi password', skipToContent: 'Vai al contenuto',
    mainMenu: 'Menu principale', footerMenu: 'Menu del piè di pagina', sideMenu: 'Menu laterale', openMenu: 'Apri il menu', closeMenu: 'Chiudi il menu', chooseLanguage: 'Scegli la lingua', submenu: 'Sottomenu {label}', updated: 'Aggiornato il {date}',
    cookieSettings: 'Impostazioni cookie', visitorStats: 'Statistiche delle visite', visitorStatsInfo: 'Contiamo le visite per migliorare questo sito. Senza cookie e senza identificarti.', saveChoices: 'Salva le scelte', close: 'Chiudi',
  },
  pt: {
    minRead: '{n} min de leitura', listen: 'Ouvir este artigo', onThisPage: 'Nesta página', share: 'Partilhar:', copyLink: 'Copiar link', copied: 'Copiado!', playEpisode: 'Reproduzir episódio',
    pageNotFound: 'Página não encontrada', pageRemoved: 'Esta página foi removida', somethingWrong: 'Algo correu mal', goHome: 'Voltar ao início',
    blog: 'Blog', blogPage: 'Blog — página {n}', readMore: 'Ler mais →', noPosts: 'Ainda não há publicações.', previous: 'Anterior', next: 'Seguinte',
    search: 'Pesquisar', searchPlaceholder: 'Pesquisar…', searchFailed: 'Algo correu mal na pesquisa. Tente novamente.', noMatches: 'Sem resultados exatos para «{q}».', related: 'Talvez procure', lookingRelated: 'À procura de conteúdo relacionado…',
    passwordProtected: 'Esta página está protegida por palavra-passe. Introduza-a para a ver.', password: 'Palavra-passe', viewPage: 'Ver página', showPassword: 'Mostrar palavra-passe', hidePassword: 'Ocultar palavra-passe', skipToContent: 'Ir para o conteúdo',
    mainMenu: 'Menu principal', footerMenu: 'Menu do rodapé', sideMenu: 'Menu lateral', openMenu: 'Abrir menu', closeMenu: 'Fechar menu', chooseLanguage: 'Escolher idioma', submenu: 'Submenu de {label}', updated: 'Atualizado em {date}',
    cookieSettings: 'Definições de cookies', visitorStats: 'Estatísticas de visitas', visitorStatsInfo: 'Contamos as visitas para melhorar este site. Não usa cookies nem identifica você.', saveChoices: 'Guardar opções', close: 'Fechar',
  },
  nl: {
    minRead: '{n} min leestijd', listen: 'Luister naar dit artikel', onThisPage: 'Op deze pagina', share: 'Delen:', copyLink: 'Link kopiëren', copied: 'Gekopieerd!', playEpisode: 'Aflevering afspelen',
    pageNotFound: 'Pagina niet gevonden', pageRemoved: 'Deze pagina is verwijderd', somethingWrong: 'Er ging iets mis', goHome: 'Naar de startpagina',
    blog: 'Blog', blogPage: 'Blog — pagina {n}', readMore: 'Lees verder →', noPosts: 'Nog geen berichten gepubliceerd.', previous: 'Vorige', next: 'Volgende',
    search: 'Zoeken', searchPlaceholder: 'Zoeken…', searchFailed: 'Er ging iets mis bij het zoeken. Probeer het opnieuw.', noMatches: 'Geen exacte resultaten voor ‘{q}’.', related: 'Misschien zoekt u', lookingRelated: 'Gerelateerde inhoud zoeken…',
    passwordProtected: 'Deze pagina is beveiligd met een wachtwoord. Voer het wachtwoord in om haar te bekijken.', password: 'Wachtwoord', viewPage: 'Pagina bekijken', showPassword: 'Wachtwoord tonen', hidePassword: 'Wachtwoord verbergen', skipToContent: 'Naar de inhoud',
    mainMenu: 'Hoofdmenu', footerMenu: 'Voettekstmenu', sideMenu: 'Zijmenu', openMenu: 'Menu openen', closeMenu: 'Menu sluiten', chooseLanguage: 'Taal kiezen', submenu: 'Submenu {label}', updated: 'Bijgewerkt op {date}',
    cookieSettings: 'Cookie-instellingen', visitorStats: 'Bezoekersstatistieken', visitorStatsInfo: 'We tellen bezoeken om deze site te verbeteren. Zonder cookies en zonder je te identificeren.', saveChoices: 'Keuzes opslaan', close: 'Sluiten',
  },
  pl: {
    minRead: '{n} min czytania', listen: 'Posłuchaj artykułu', onThisPage: 'Na tej stronie', share: 'Udostępnij:', copyLink: 'Kopiuj link', copied: 'Skopiowano!', playEpisode: 'Odtwórz odcinek',
    pageNotFound: 'Nie znaleziono strony', pageRemoved: 'Ta strona została usunięta', somethingWrong: 'Coś poszło nie tak', goHome: 'Strona główna',
    blog: 'Blog', blogPage: 'Blog — strona {n}', readMore: 'Czytaj dalej →', noPosts: 'Nie opublikowano jeszcze żadnych wpisów.', previous: 'Poprzednia', next: 'Następna',
    search: 'Szukaj', searchPlaceholder: 'Szukaj…', searchFailed: 'Podczas wyszukiwania coś poszło nie tak. Spróbuj ponownie.', noMatches: 'Brak dokładnych wyników dla „{q}”.', related: 'Być może szukasz', lookingRelated: 'Szukam podobnych treści…',
    passwordProtected: 'Ta strona jest chroniona hasłem. Wpisz hasło, aby ją zobaczyć.', password: 'Hasło', viewPage: 'Zobacz stronę', showPassword: 'Pokaż hasło', hidePassword: 'Ukryj hasło', skipToContent: 'Przejdź do treści',
    mainMenu: 'Menu główne', footerMenu: 'Menu stopki', sideMenu: 'Menu boczne', openMenu: 'Otwórz menu', closeMenu: 'Zamknij menu', chooseLanguage: 'Wybierz język', submenu: 'Podmenu {label}', updated: 'Zaktualizowano {date}',
    cookieSettings: 'Ustawienia plików cookie', visitorStats: 'Statystyki odwiedzin', visitorStatsInfo: 'Liczymy odwiedziny, aby ulepszać tę stronę. Bez plików cookie i bez identyfikowania Ciebie.', saveChoices: 'Zapisz wybór', close: 'Zamknij',
  },
  ja: {
    minRead: '{n}分で読めます', listen: 'この記事を聴く', onThisPage: 'このページの内容', share: '共有:', copyLink: 'リンクをコピー', copied: 'コピーしました', playEpisode: 'エピソードを再生',
    pageNotFound: 'ページが見つかりません', pageRemoved: 'このページは削除されました', somethingWrong: '問題が発生しました', goHome: 'ホームへ',
    blog: 'ブログ', blogPage: 'ブログ — {n}ページ', readMore: '続きを読む →', noPosts: 'まだ投稿はありません。', previous: '前へ', next: '次へ',
    search: '検索', searchPlaceholder: '検索…', searchFailed: '検索中に問題が発生しました。もう一度お試しください。', noMatches: '「{q}」に完全に一致する結果はありません。', related: 'お探しのものはこちらかもしれません', lookingRelated: '関連コンテンツを探しています…',
    passwordProtected: 'このページはパスワードで保護されています。表示するにはパスワードを入力してください。', password: 'パスワード', viewPage: 'ページを表示', showPassword: 'パスワードを表示', hidePassword: 'パスワードを隠す', skipToContent: 'コンテンツへスキップ',
    mainMenu: 'メインメニュー', footerMenu: 'フッターメニュー', sideMenu: 'サイドメニュー', openMenu: 'メニューを開く', closeMenu: 'メニューを閉じる', chooseLanguage: '言語を選択', submenu: '{label}のサブメニュー', updated: '{date} 更新',
    cookieSettings: 'Cookie 設定', visitorStats: '訪問統計', visitorStatsInfo: 'このサイトを改善するために閲覧数を数えています。Cookie は使わず、個人を特定することもありません。', saveChoices: '選択を保存', close: '閉じる',
  },
  'zh-CN': {
    minRead: '阅读需 {n} 分钟', listen: '收听本文', onThisPage: '本页内容', share: '分享：', copyLink: '复制链接', copied: '已复制！', playEpisode: '播放本集',
    pageNotFound: '找不到页面', pageRemoved: '此页面已被删除', somethingWrong: '出现问题', goHome: '返回首页',
    blog: '博客', blogPage: '博客 — 第 {n} 页', readMore: '阅读全文 →', noPosts: '暂无文章。', previous: '上一页', next: '下一页',
    search: '搜索', searchPlaceholder: '搜索…', searchFailed: '搜索时出现问题，请重试。', noMatches: '没有与“{q}”完全匹配的结果。', related: '您可能在找', lookingRelated: '正在查找相关内容…',
    passwordProtected: '此页面受密码保护。请输入密码查看。', password: '密码', viewPage: '查看页面', showPassword: '显示密码', hidePassword: '隐藏密码', skipToContent: '跳到内容',
    mainMenu: '主菜单', footerMenu: '页脚菜单', sideMenu: '侧边菜单', openMenu: '打开菜单', closeMenu: '关闭菜单', chooseLanguage: '选择语言', submenu: '{label}子菜单', updated: '更新于 {date}',
    cookieSettings: 'Cookie 设置', visitorStats: '访问统计', visitorStatsInfo: '我们统计访问次数以改进本网站。不使用 Cookie，也不会识别您的身份。', saveChoices: '保存选择', close: '关闭',
  },
  'zh-TW': {
    minRead: '閱讀需 {n} 分鐘', listen: '收聽本文', onThisPage: '本頁內容', share: '分享：', copyLink: '複製連結', copied: '已複製！', playEpisode: '播放本集',
    pageNotFound: '找不到頁面', pageRemoved: '此頁面已被刪除', somethingWrong: '發生問題', goHome: '返回首頁',
    blog: '部落格', blogPage: '部落格 — 第 {n} 頁', readMore: '閱讀全文 →', noPosts: '目前還沒有文章。', previous: '上一頁', next: '下一頁',
    search: '搜尋', searchPlaceholder: '搜尋…', searchFailed: '搜尋時發生問題，請再試一次。', noMatches: '沒有與「{q}」完全相符的結果。', related: '您可能在找', lookingRelated: '正在尋找相關內容…',
    passwordProtected: '此頁面受密碼保護。請輸入密碼以檢視。', password: '密碼', viewPage: '檢視頁面', showPassword: '顯示密碼', hidePassword: '隱藏密碼', skipToContent: '跳到內容',
    mainMenu: '主選單', footerMenu: '頁尾選單', sideMenu: '側邊選單', openMenu: '開啟選單', closeMenu: '關閉選單', chooseLanguage: '選擇語言', submenu: '{label}子選單', updated: '更新於 {date}',
    cookieSettings: 'Cookie 設定', visitorStats: '造訪統計', visitorStatsInfo: '我們統計造訪次數以改善本網站。不使用 Cookie，也不會識別您的身分。', saveChoices: '儲存選擇', close: '關閉',
  },
  ko: {
    minRead: '{n}분 분량', listen: '이 글 듣기', onThisPage: '이 페이지의 내용', share: '공유:', copyLink: '링크 복사', copied: '복사했습니다!', playEpisode: '에피소드 재생',
    pageNotFound: '페이지를 찾을 수 없습니다', pageRemoved: '삭제된 페이지입니다', somethingWrong: '문제가 발생했습니다', goHome: '홈으로',
    blog: '블로그', blogPage: '블로그 — {n}페이지', readMore: '더 읽기 →', noPosts: '아직 게시된 글이 없습니다.', previous: '이전', next: '다음',
    search: '검색', searchPlaceholder: '검색…', searchFailed: '검색 중 문제가 발생했습니다. 다시 시도해 주세요.', noMatches: '‘{q}’와 정확히 일치하는 결과가 없습니다.', related: '찾으시는 내용일 수 있습니다', lookingRelated: '관련 콘텐츠를 찾는 중…',
    passwordProtected: '비밀번호로 보호된 페이지입니다. 보려면 비밀번호를 입력하세요.', password: '비밀번호', viewPage: '페이지 보기', showPassword: '비밀번호 표시', hidePassword: '비밀번호 숨기기', skipToContent: '본문으로 건너뛰기',
    mainMenu: '주 메뉴', footerMenu: '바닥글 메뉴', sideMenu: '사이드 메뉴', openMenu: '메뉴 열기', closeMenu: '메뉴 닫기', chooseLanguage: '언어 선택', submenu: '{label} 하위 메뉴', updated: '{date} 업데이트',
    cookieSettings: '쿠키 설정', visitorStats: '방문 통계', visitorStatsInfo: '사이트 개선을 위해 방문 수를 집계합니다. 쿠키를 사용하지 않으며 개인을 식별하지 않습니다.', saveChoices: '선택 저장', close: '닫기',
  },
  ar: {
    minRead: 'قراءة {n} دقائق', listen: 'استمع إلى هذا المقال', onThisPage: 'في هذه الصفحة', share: 'مشاركة:', copyLink: 'نسخ الرابط', copied: 'تم النسخ!', playEpisode: 'تشغيل الحلقة',
    pageNotFound: 'الصفحة غير موجودة', pageRemoved: 'تمت إزالة هذه الصفحة', somethingWrong: 'حدث خطأ ما', goHome: 'العودة إلى الرئيسية',
    blog: 'المدونة', blogPage: 'المدونة — الصفحة {n}', readMore: '← اقرأ المزيد', noPosts: 'لا توجد منشورات بعد.', previous: 'السابق', next: 'التالي',
    search: 'بحث', searchPlaceholder: 'ابحث…', searchFailed: 'حدث خطأ أثناء البحث. يرجى المحاولة مرة أخرى.', noMatches: 'لا توجد نتائج مطابقة تمامًا لـ «{q}».', related: 'ربما تبحث عن', lookingRelated: 'جارٍ البحث عن محتوى ذي صلة…',
    passwordProtected: 'هذه الصفحة محمية بكلمة مرور. أدخل كلمة المرور لعرضها.', password: 'كلمة المرور', viewPage: 'عرض الصفحة', showPassword: 'إظهار كلمة المرور', hidePassword: 'إخفاء كلمة المرور', skipToContent: 'انتقل إلى المحتوى',
    mainMenu: 'القائمة الرئيسية', footerMenu: 'قائمة التذييل', sideMenu: 'القائمة الجانبية', openMenu: 'فتح القائمة', closeMenu: 'إغلاق القائمة', chooseLanguage: 'اختيار اللغة', submenu: 'القائمة الفرعية لـ {label}', updated: 'آخر تحديث {date}',
    cookieSettings: 'إعدادات ملفات تعريف الارتباط', visitorStats: 'إحصاءات الزيارات', visitorStatsInfo: 'نحصي الزيارات لتحسين هذا الموقع، دون استخدام ملفات تعريف الارتباط ودون تحديد هويتك.', saveChoices: 'حفظ الاختيارات', close: 'إغلاق',
  },
  ru: {
    minRead: '{n} мин чтения', listen: 'Прослушать статью', onThisPage: 'На этой странице', share: 'Поделиться:', copyLink: 'Копировать ссылку', copied: 'Скопировано!', playEpisode: 'Слушать выпуск',
    pageNotFound: 'Страница не найдена', pageRemoved: 'Эта страница удалена', somethingWrong: 'Что-то пошло не так', goHome: 'На главную',
    blog: 'Блог', blogPage: 'Блог — страница {n}', readMore: 'Читать далее →', noPosts: 'Записей пока нет.', previous: 'Назад', next: 'Вперёд',
    search: 'Поиск', searchPlaceholder: 'Поиск…', searchFailed: 'Во время поиска что-то пошло не так. Попробуйте ещё раз.', noMatches: 'Нет точных совпадений для «{q}».', related: 'Возможно, вы ищете', lookingRelated: 'Ищем похожие материалы…',
    passwordProtected: 'Эта страница защищена паролем. Введите пароль, чтобы её открыть.', password: 'Пароль', viewPage: 'Открыть страницу', showPassword: 'Показать пароль', hidePassword: 'Скрыть пароль', skipToContent: 'Перейти к содержимому',
    mainMenu: 'Главное меню', footerMenu: 'Меню в подвале', sideMenu: 'Боковое меню', openMenu: 'Открыть меню', closeMenu: 'Закрыть меню', chooseLanguage: 'Выбрать язык', submenu: 'Подменю «{label}»', updated: 'Обновлено {date}',
    cookieSettings: 'Настройки файлов cookie', visitorStats: 'Статистика посещений', visitorStatsInfo: 'Мы считаем посещения, чтобы улучшать этот сайт. Без файлов cookie и без установления вашей личности.', saveChoices: 'Сохранить выбор', close: 'Закрыть',
  },
  hi: {
    minRead: '{n} मिनट में पढ़ें', listen: 'यह लेख सुनें', onThisPage: 'इस पेज पर', share: 'शेयर करें:', copyLink: 'लिंक कॉपी करें', copied: 'कॉपी हो गया!', playEpisode: 'एपिसोड चलाएँ',
    pageNotFound: 'पेज नहीं मिला', pageRemoved: 'यह पेज हटा दिया गया है', somethingWrong: 'कुछ गड़बड़ हो गई', goHome: 'होम पर जाएँ',
    blog: 'ब्लॉग', blogPage: 'ब्लॉग — पेज {n}', readMore: 'और पढ़ें →', noPosts: 'अभी तक कोई पोस्ट प्रकाशित नहीं हुई।', previous: 'पिछला', next: 'अगला',
    search: 'खोजें', searchPlaceholder: 'खोजें…', searchFailed: 'खोज में कुछ गड़बड़ हो गई। कृपया फिर से कोशिश करें।', noMatches: '“{q}” से पूरी तरह मेल खाने वाला कोई परिणाम नहीं।', related: 'शायद आप यह ढूँढ रहे हैं', lookingRelated: 'संबंधित सामग्री खोजी जा रही है…',
    passwordProtected: 'यह पेज पासवर्ड से सुरक्षित है। देखने के लिए पासवर्ड डालें।', password: 'पासवर्ड', viewPage: 'पेज देखें', showPassword: 'पासवर्ड दिखाएँ', hidePassword: 'पासवर्ड छिपाएँ', skipToContent: 'सामग्री पर जाएं',
    mainMenu: 'मुख्य मेनू', footerMenu: 'फ़ुटर मेनू', sideMenu: 'साइड मेनू', openMenu: 'मेनू खोलें', closeMenu: 'मेनू बंद करें', chooseLanguage: 'भाषा चुनें', submenu: '{label} सबमेनू', updated: 'अपडेट किया गया {date}',
    cookieSettings: 'कुकी सेटिंग', visitorStats: 'विज़िट के आँकड़े', visitorStatsInfo: 'इस साइट को बेहतर बनाने के लिए हम विज़िट गिनते हैं। इसमें कुकी का उपयोग नहीं होता और आपकी पहचान नहीं की जाती।', saveChoices: 'विकल्प सहेजें', close: 'बंद करें',
  },
}

/** The public text for a language: its exact code, else its base language (pt-BR → pt), else English. */
export function publicTextFor(locale: string | null | undefined): PublicText {
  const code = locale ?? 'en'
  return TEXT[code] ?? TEXT[code.split('-')[0]!] ?? PUBLIC_TEXT_EN
}

/** One string, with `{n}` / `{q}` filled in. */
export function publicText(locale: string | null | undefined, key: PublicTextKey, vars: Record<string, string | number> = {}): string {
  return publicTextFor(locale)[key].replace(/\{(\w+)\}/g, (m, name: string) => (name in vars ? String(vars[name]) : m))
}
