/**
 * アプリ内で自分で投げるエラーは、メッセージ文字列ではなく「コード」で分類する（画面文言は辞書から引く）。
 * message はログ・テスト・「エラーの詳細」用で、日本語のまま。
 */
export type AppErrorCode =
  | "wallet-rejected"
  | "insufficient-funds"
  | "already-revoked"
  | "not-issuer"
  | "wrong-network"
  | "schema-mismatch"
  | "tx-failed"
  | "network"
  | "not-connected"
  | "wallet-not-found"
  | "accounts-rejected"
  | "switch-failed"
  | "bulk-resume-wallet-mismatch"
  | "deadline-expired"
  | "deadline-too-far"
  | "daily-budget-exhausted"
  | "data-too-long"
  | "schema-not-allowed"
  | "pool-balance-insufficient"
  | "reimbursement-failed"
  | "donation-below-min"
  | "give-below-min"
  | "invalid-target"
  | "direct-transfer-not-allowed"
  | "unknown";

export class AppError extends Error {
  constructor(
    public code: AppErrorCode,
    message: string,
    public vars?: Record<string, string | number>,
  ) {
    super(message);
    this.name = "AppError";
  }
}

export const isAppError = (e: unknown): e is AppError => e instanceof AppError;
