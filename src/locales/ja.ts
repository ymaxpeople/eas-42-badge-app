/**
 * 日本語（基準辞書）。en.ts / es.ts は `satisfies Messages` でこの形に合わせる。
 * ルール:
 *  - 葉はすべて string。複数形は `.one` / `.other` の2キーで持つ（日本語は両方同じ文言）。
 *  - `{name}` は差し込み。t() が値を HTML エスケープする。値に HTML を入れたい場合は `{name:html}`（コピー/リンク部品など、アプリ側で組み立て済みの安全な HTML のみ）。
 *  - `<strong>` など辞書内のタグは許可（辞書は開発者が書く固定文言のみ）。
 *  - バッジ本文（イベント名・カテゴリ・説明）やアドレス・UID など「オンチェーンの値」は辞書に入れない。
 */
export const ja = {
  meta: {
    title: "42 バッジ — 発行・閲覧（テストネット）",
    description: "42 Chain テストネットでイベント参加バッジを発行・閲覧・取り消しする最小ツール（ローカル専用）。",
  },

  lang: {
    groupLabel: "表示言語",
    changed: "表示言語を日本語に変更しました", // 切替後に #sr-live へ流す
    name: { ja: "日本語", en: "English", es: "Español" }, // 自称。全言語で同じ（翻訳しない）
  },

  env: {
    banner: "テストネット（練習用）です。ここで発行したバッジは本番の実績にはなりません。",
  },

  header: {
    title: "42 バッジ",
    sub: "イベント参加などの実績を、ブロックチェーンに記録して確認できます",
  },

  tabs: {
    label: "画面",
    issue: "バッジを発行する",
    view: "バッジを見る・取り消す",
  },

  wallet: {
    connecting: "接続中…",
    notDetected: "ウォレット未検出",
    connect: "ウォレットを接続",
    switch: "ウォレットを切り替え",
    wrongNetwork: "ネットワーク違い",
    copyConnected: "接続中のアドレスをコピー",
    copyAddress: "アドレスをコピー",
  },

  banner: {
    schemaMismatchTitle: "オンチェーンのスキーマが想定と異なるため、発行と取り消しを停止しています",
    noWalletTitle: "ウォレットが見つかりません",
    noWalletBody:
      "発行・取り消しには MetaMask などのウォレットが必要です。署名モードならガス代（TEST42）は不要です。バッジの閲覧はウォレットなしで使えます。",
    getWallet: "ウォレットの入手方法",
    connectFailedTitle: "ウォレットに接続できませんでした",
    switchCancelled: "切り替えがキャンセルされました。もう一度お試しください。",
    wrongNetworkTitle: "ウォレットが別のネットワークにつながっています（chainId {chainId}）",
    wrongNetworkBody: "発行・取り消しにはテストネットが必要です。",
    switchNetwork: "テストネットに切り替える",
  },

  common: {
    required: "必須",
    optional: "任意",
    copy: "コピー",
    copied: "コピーしました",
    copyFailed: "コピーできませんでした（手動で選択してください）",
    copyFailedShort: "コピーできませんでした",
    close: "閉じる",
    cancel: "キャンセル",
    none: "—",
    recommended: "おすすめ",
  },

  issue: {
    step1: "バッジの内容",
    step2: "発行の方法",
    step3: "実行",
    eventLabel: "イベント名",
    eventHint: "バッジの名前として表示されます",
    eventPlaceholder: "例: Cardano Meetup Tokyo 2026",
    categoryLabel: "カテゴリ",
    categoryHint: "迷ったら attendance（参加）",
    categoryPlaceholder: "例: attendance",
    descLabel: "説明",
    descPlaceholder: "例: Attended the event",
    recipientLabel: "受け取る人のアドレス",
    recipientHint: "0x から始まる 42 文字。受け取る人のウォレットで確認できます",
    publicTitle: "入力内容はブロックチェーン上に公開されます",
    publicBody:
      "イベント名・カテゴリ・説明・受け取るアドレスは誰でも閲覧でき、あとから消せません。氏名・メールアドレス・電話番号などの個人情報は入力しないでください。",
    ackLabel: "個人情報を含んでいないことを確認しました",
    ackRequiredHint: "「個人情報を含んでいない」にチェックすると押せます",
    errEventRequired: "イベント名を入力してください。",
    errCategoryRequired: "カテゴリを入力してください。",
    errAddressInvalid: "0x から始まる42文字のアドレスを入力してください。",
    errAddressChecksum: "大文字・小文字が正しくない可能性があります。コピーし直してください。",
    actionDirect: "ウォレットで発行する",
    actionSigned: "署名して依頼データを作る",
    actionBusy: "処理中…",
    actionNoWallet: "ウォレットが必要です",
    reasonNoWallet: "ウォレットが見つかりません（上のお知らせを参照）。",
    reasonSchemaStopped: "スキーマが想定と異なるため停止しています。",
    actionConnectDirect: "ウォレットを接続して発行する",
    actionConnectSigned: "ウォレットを接続して署名する",
    actionSwitchDirect: "テストネットに切り替えて発行する",
    actionSwitchSigned: "テストネットに切り替えて署名する",
  },

  expiry: {
    label: "有効期限",
    presetNone: "期限なし",
    preset1m: "1か月",
    preset3m: "3か月",
    preset1y: "1年",
    presetCustom: "日時を指定",
    customLabel: "日時（この端末の時刻で入力）",
    msgNone: "無期限のバッジです。有効期限は発行後に変更できません（取り消しはできます）。",
    msgChoose: "日時を指定してください。",
    msgWillExpire: "<strong>{time}</strong> に有効期限が切れます。発行後は変更できません。",
    errCustomEmpty: "日時を入力してください。",
    errFormat: "有効期限の形式が正しくありません。",
    errInvalid: "有効期限の日時が正しくありません。",
    errUnparsable: "有効期限の日時を解釈できません。",
    errPast: "有効期限が過去です。未来の日時を指定してください（空欄なら期限なし）。",
    errTooSoon: "有効期限は今から {sec} 秒より先にしてください（送信・承認に時間がかかるため）。",
    summaryNone: "なし（無期限）",
  },

  mode: {
    groupIssue: "発行の方法",
    issueDirectTitle: "ウォレットで直接発行",
    issueDirectDesc: "ウォレットで承認すると、その場で発行が完了します。",
    issueSignedTitle: "署名だけして、運営に送信を依頼",
    issueSignedDesc: "ガス代はかかりません。署名データを運営に渡すと、運営が送信して発行が完了します。",
    tagGasNeeded: "ガス代（TEST42）が必要",
    tagGasFree: "ガス代 不要",
    tagOperatorWait: "運営の送信待ち",
    zeroBalanceHint: "このウォレットにはガス代（TEST42）がありません。署名モードの利用をおすすめします。",
    deadlineLabel: "運営が送信できる期限",
    deadlineOption: { one: "{n} 日", other: "{n} 日" },
    deadlineHint: "この期限を過ぎると送信できません。期限切れの場合はもう一度署名します。",
  },

  steps: {
    checkContent: "内容をチェック",
    approveWallet: "ウォレットで承認してください",
    approveWalletSub: "ウォレットの画面（拡張機能）を開いて「承認」を押してください",
    sending: "ブロックチェーンに送信中",
    confirming: "完了を確認中",
    signWallet: "ウォレットで署名してください",
    signWalletSub: "署名だけで、ガス代はかかりません",
    buildPayload: "署名データを作成",
    checkLatest: "最新の状態を確認",
    sendingShort: "送信中",
    confirmingShort: "完了を確認",
  },

  result: {
    issuedTitle: "発行しました",
    recipient: "受取人",
    expiration: "有効期限",
    issuer: "発行者",
    viewThisBadge: "このバッジを見る",
    issueAnother: "同じイベントでもう1件発行",
    techTxUidGas: "技術情報（Tx・UID・ガス代）",
    transaction: "トランザクション",
    uid: "UID",
    uidMissing: "（ログから取得できませんでした）",
    gasFee: "ガス代",
    revokedTitle: "取り消しました",
    targetUid: "対象 UID",
  },

  signed: {
    titleIssue: "署名しました。まだ発行は完了していません",
    titleRevoke: "署名しました。まだ取り消しは完了していません",
    lead: "運営に署名データを渡して、送信してもらってください。",
    step1: "署名データ（JSON）をダウンロードする",
    step2: "運営（リレイヤー担当）に渡す",
    step3Issue: "運営が送信すると発行完了。「バッジを見る・取り消す」画面に表示されます",
    step3Revoke: "運営が送信すると取り消し完了。「バッジを見る・取り消す」画面で「取り消し済み」と表示されます",
    deadlineTitle: "送信の期限：{time} まで",
    deadlineBody: "期限を過ぎると送信できません。その場合はもう一度署名してください。",
    download: "署名データをダウンロード",
    techSummary: "署名データの中身・運営向け手順（技術情報）",
    operatorNote: "運営向け: <span class=\"mono\">npm run relay -- payload.json</span> で送信します（発行・取り消しとも同じコマンドです）。",
    summaryRecipient: "受取人 {recipient:html}",
    summaryExpiration: "有効期限 {expiration}",
    summaryTarget: "対象: {name}",
    signerIssue: "発行者（署名者）",
    signerRevoke: "取り消し者（署名者）",
    recoveredMatch: "（復元一致 ✓）",
    signatureDeadline: "署名の期限",
  },

  view: {
    title: "受け取ったバッジを見る",
    lead: "アドレスを入れると、そのアドレスが受け取ったバッジを一覧で表示します。ウォレットの接続は不要です。",
    addressLabel: "アドレス",
    search: "検索する",
    searching: "検索中…",
    useMyAddress: "自分のアドレスを入れる",
    retry: "もう一度検索する",
    notFoundTitle: "このアドレスが受け取ったバッジは見つかりませんでした。",
    notFoundBody: "アドレスが正しいか確認してください。発行直後は反映まで数十秒かかることがあります。",
    summary: {
      one: "{n} 件のバッジが見つかりました（有効 {valid} ／ 期限切れ {expired} ／ 取り消し済み {revoked}）",
      other: "{n} 件のバッジが見つかりました（有効 {valid} ／ 期限切れ {expired} ／ 取り消し済み {revoked}）",
    },
    filterLabel: "状態で絞り込み",
    filterAll: "すべて",
    noneInFilter: "この状態のバッジはありません。",
    connectToRevokeHint: "ウォレットを接続すると、発行者の方は取り消せます。",
  },

  status: {
    valid: "有効",
    expired: "期限切れ",
    revoked: "取り消し済み",
  },

  card: {
    undecodable: "（内容を読み取れません）",
    revokeButton: "このバッジを取り消す…",
    viewOnExplorer: "エクスプローラーで見る",
    stateRevoked: "{time} に発行者が取り消しました",
    stateExpired: "{time} に有効期限が切れました",
    stateNoExpiry: "有効期限なし",
    stateValidUntil: "{time} まで有効",
    issuedAt: "発行日",
    issuer: "発行者",
    copyIssuer: "発行者のアドレスをコピー",
    techSummary: "技術情報（UID・トランザクション など）",
    uid: "UID",
    issueTx: "発行トランザクション",
    recipient: "受取人",
    delivery: "送信方法",
    deliverySigned: "署名のみ（運営が送信・EIP712Proxy 経由）",
    deliveryDirect: "ウォレットから直接送信",
    revokedAt: "取り消し日時",
    statusLabel: "状態",
    rawData: "生データ",
  },

  revoke: {
    dialogTitle: "このバッジを取り消しますか？",
    progressTitle: "取り消し",
    targetRecipient: "受取人 {recipient}",
    targetIssued: "発行 {time}",
    irreversibleTitle: "取り消しは元に戻せません",
    irreversibleBody:
      "発行した記録はブロックチェーン上に残り、「取り消し済み」と表示されます。受け取った人にも取り消しは見えます。",
    howSigned:
      "このバッジは署名だけで発行されたため、<strong>署名だけして運営に送信を依頼</strong>します（ガス代不要・運営が送信すると取り消しが完了します）。",
    howDirect:
      "このバッジはウォレットから直接発行されたため、<strong>ウォレットで直接取り消し</strong>ます（ガス代（TEST42）が必要・その場で完了します）。",
    zeroGasHint: "このウォレットにはガス代（TEST42）がありません。取り消しには TEST42 が必要です。",
    execute: "取り消しを実行する",
  },

  tech: {
    summary: "技術情報（ネットワーク・コントラクト）",
    network: "ネットワーク",
    networkValue: "42 Chain テストネット（chainId {chainId}）",
    explorer: "エクスプローラー",
    schema: "スキーマ",
    schemaUid: "スキーマ UID",
    schemaCheck: "スキーマ確認",
    checking: "確認中…",
    schemaMatch: "オンチェーンと一致",
    schemaMismatch: "想定と異なります: {schema}",
    domain: "EIP-712 ドメイン",
    loading: "読み込み中…",
    source: "取得元",
    sourceNone: "（まだ検索していません）",
    errorDetail: "エラーの詳細",
  },

  footer: {
    localOnly: "ローカル専用ツール。メインネットには接続しません。",
  },

  error: {
    rejectedTitle: "ウォレットで拒否されました",
    rejectedBody: "操作はキャンセルされました。もう一度お試しください。",
    insufficientTitle: "ガス代（TEST42）が足りません",
    insufficientBody: "このウォレットには送信に必要なガス代がありません。署名モードなら、ガス代なしで運営に送信を依頼できます。",
    switchToSigned: "署名モードに切り替える",
    alreadyRevokedTitle: "すでに取り消し済みです",
    alreadyRevokedBody: "一覧を更新しました。",
    notIssuerTitle: "このウォレットでは取り消せません",
    notIssuerBody: "取り消せるのは発行したウォレットだけです。発行者のウォレットに切り替えてください。",
    wrongNetworkTitle: "ネットワークが違います",
    wrongNetworkBody: "ウォレットをテストネットに切り替えてください。",
    schemaTitle: "スキーマの確認に失敗しました",
    schemaBody: "安全のため操作を中止しました。時間をおいて再度お試しください。",
    txFailedTitle: "トランザクションが失敗しました",
    txFailedBody: "ブロックチェーン側で拒否されました。入力内容を確認して、もう一度お試しください。",
    networkTitle: "通信に失敗しました",
    networkBody: "ネットワーク接続を確認して、もう一度お試しください。",
    genericTitle: "うまくいきませんでした",
    genericBody: "もう一度お試しください。解決しない場合は、エラーの詳細を運営に伝えてください。",

    notConnected: "ウォレットが接続されていません。",
    walletNotFound: "ウォレットが見つかりません。MetaMask などの EIP-1193 対応ウォレットをインストールしてください。",
    accountsRejected: "アカウントが拒否されました。",
    switchFailed: "42 Chain テストネット（chainId {chainId}）への切り替えに失敗しました。ウォレットでチェーンを追加してください。",
  },
};

export type Messages = typeof ja;
