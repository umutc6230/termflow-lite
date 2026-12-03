# agent-resume - Geri yuklenen ajan sekmesini kendi oturumuyla surdurmek

Durum: UYGULANDI 2026-10-14 (dal `feature/agent-hooks`). Bagimli: agent-hooks. Ortak kurallar: [README.md](README.md).

## Amac
Orca'da ajanlar ayri bir arka plan servisinde yasar, uygulama kapansa da olmez. TermFlow'da Quit,
guncelleme ya da cokme tum ajanlari oldurur. Ayri servis buyuk bir mimari degisiklik; bunun yerine
ayni kullanici faydasinin buyuk kismini ucuza veren yol: yeniden acilista ajan sekmesi bos shell ya da
yeni ajan yerine kaldigi konusmayla (`claude --resume <id>`, `codex resume <id>`, `opencode --session <id>`) acilir.
Surdurme argumanlari bugun zaten var (`profileResolver.ts`).

## Mevcut karar ile catisma (ONAY GEREKLI)
`PersistedSession` yorumu: "ajan konusma referansi (resumeSession) bilincli olarak yazilmaz" ve
`SessionStore` bu alani dusurur. Bu modul o karari su kosulla degistirir: yalniz `{ agent, id }` yazilir
(konusma icerigi degil), ayar acikken.

## Davranis
- Oturum kimligi kaynagi: agent-hooks (`SessionStart.session_id` Claude, `notify thread-id` Codex). Hook yoksa
  mevcut oturum tarayicisinin eslestirmesi (cwd + baslangic zamani, `AgentSessionOwnershipStore`) yedek.
- Acilista ajan sekmesi icin: kimlik varsa sekme `resume` argumaniyla baslar; scrollback-restore varsa eski cikti
  ustte, ayirici "resuming <agent> session" altta.
- Yalniz kapanista ajan bostaysa (`done`/`needs-input`) otomatik surdurulur. Kapanista ajan calisiyorsa
  (`working`) tur yarida kesilmistir: sekme bir kart gosterir: "Claude Code was working when TermFlow closed.
  [Resume] [Start fresh]" (in-app, native dialog yok).
- Surdurme basarisiz olursa (ajan cikis kodu != 0 ilk 5 sn icinde) sekme normal ajan baslangicina duser ve toast gosterir.
- Ayar `resumeAgentsOnRestore: 'off' | 'ask' | 'auto'` (varsayilan `ask`: her sekme icin kart).
- Kapanis onayi: pencere kapatilip calisan ajan varsa mevcut "Confirm before close" metni "N agents are working;
  they will be resumed next time" seklinde bilgilendirir.

## Basari olcutleri
- Bos Claude sekmesi olan oturum kapatilip acilinca ayni konusma devam eder (ilk mesajda onceki baglam var).
- Calisirken kapatilan sekme Resume / Start fresh karti gosterir.
- Ayar `off` iken `session.json`'da ajan kimligi yok.
- Silinmis ya da baska makineye ait oturum kimligi sekmeyi bozmaz.

## Test
- Birim: `SessionStore` normalize (`resumeSession` yalniz `{agent,id}` ve izinli ajanlarla), karar tablosu
  (ayar x kapanis durumu -> auto/kart/hicbiri), basarisiz surdurme yedegi.
- E2E: sahte ajan betigi `--resume <id>` argumanini ekrana yazar; yeniden acilista arguman dogrulanir.

## Dilimler
1. Kimligi sekmeye bagla + `session.json`'a yaz/oku (ayar arkasinda).
2. Acilista auto/ask akisi + kart + basarisiz yedek.
3. Kapanis onayi metni, Remote Access sekme listesine "resumed" etiketi.

## Uygulama notlari (2026-10-14)
- Catisma yoktu: `sanitizeSession` `resumeSession`'i zaten sakliyordu (dosyadaki "duser" yorumu eskimis); oturum tarayicisindan
  surdurulen sekmeler bugun de otomatik surduruluyordu. Bu modul taze baslatilan ajan sekmelerinin kimligini de kaydeder.
- Kimlik: Claude `agentHook.sessionId` (ilk UserPromptSubmit), Codex ilk tur sonunda `agentSessions.list` ile ayni klasorde sekmeden
  sonra baslamis, baska sekmeye ait olmayan en yeni oturum (`terminal/agentResume.ts pickStartedSession`, testli). OpenCode: yalniz
  tarayicidan surdurulenler.
- Kimlik `tab.resumeSession`'a degil yalniz `session.json`'a yazilir (App kaydinda `persistedResume`); `resumeSession` TerminalView
  efektinin bagimliligi oldugu icin calisan sekmede degistirmek terminali yeniden kurardi.
- Ayar `resumeAgentsOnRestore` boolean, varsayilan acik (`ask` karti ve "calisirken kapandi" karti YAPILMADI: mevcut tarayici akisi
  da otomatik surduruyordu; kart yerine basarisiz surdurmede toast).
- Basarisiz surdurme: surec 8 sn icinde sifir disi kodla biterse toast + `dropResume` -> efekt yeniden calisir, temiz baslar.
- E2E: `e2e/agent-hooks.spec.ts` "a restart resumes ...". Gercek daemon (Orca gibi) ayri is; bu modul onu engellemez.

## Calisirken kapandi karti (2026-11-02)
- Kayit: `session.json` sekmesine `interrupted: true` yazilir: kapanista `agentHook.state === 'working'` (Claude hook'u, Codex basligi)
  ya da onceki kartin henuz yanitlanmamis olmasi; surdurulecek konusma (`resumeSession`) yoksa yazilmaz (`persistedInterrupted`).
  Kayit her store degisikliginde (300 ms debounce) yapildigi icin cokmede de gecerli.
- Acilis: konusma her zamanki gibi surdurulur; sekmenin ustunde terminali kapatmayan kart: "<sekme> was working when TermFlow closed."
  [Continue task] istemi (`CONTINUE_PROMPT`) sesli girisle ayni yoldan (bracketed paste + 80 ms sonra Enter) gonderir; [Dismiss] kapatir.
  Surdurme basarisiz olursa `dropResume` karti da kaldirir.
- OpenCode'da hook yok: calisma durumu bilinmedigi icin kart cikmaz. E2E: `agent-hooks.spec.ts` "a restart resumes ...".
- Otomatik devam (2026-11-03): ayar `autoContinueInterrupted` (varsayilan acik). Acikken kart cikmaz; ajanin PTY ciktisi
  `AUTO_CONTINUE_QUIET_MS` (2 sn) durulunca istem kendiliginden gider, odak calinmaz. `AUTO_CONTINUE_TIMEOUT_MS` (30 sn) icinde
  hazir olmazsa kart gosterilir. Kapaliyken kart. Karar `autoContinueStep` (saf, testli).
