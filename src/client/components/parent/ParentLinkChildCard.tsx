import { CheckCircle2, Link2 } from "lucide-react";
import { useEffect, useState, type SubmitEvent } from "react";
import { useI18n } from "../../i18n/context";
import { redeemParentLinkCode } from "../../lib/api";
import { getLocalizedErrorMessage } from "../../lib/errors";
import {
  clearPendingCodeFromBrowser,
  readPendingLinkCodeFromStorage,
} from "../../lib/roster-import";

interface ParentLinkChildCardProps {
  onChildLinked?: (studentId: string) => Promise<void> | void;
  compact?: boolean;
  onClose?: () => void;
  initialLinkCode?: string | null;
  onConsumeLinkCode?: () => void;
}

export function ParentLinkChildCard({
  onChildLinked,
  compact = false,
  onClose,
  initialLinkCode,
  onConsumeLinkCode,
}: ParentLinkChildCardProps) {
  const { t } = useI18n();
  const [linkCode, setLinkCode] = useState(() => {
    const seed = initialLinkCode?.trim() || readPendingLinkCodeFromStorage() || "";
    return seed.toUpperCase();
  });
  const [relationship, setRelationship] = useState<"mother" | "father" | "guardian">("mother");
  const [redeeming, setRedeeming] = useState(false);
  const [linkNotice, setLinkNotice] = useState<string | null>(null);
  const [linkError, setLinkError] = useState<string | null>(null);

  useEffect(() => {
    const incoming = initialLinkCode?.trim();
    if (incoming) {
      setLinkCode(incoming.toUpperCase());
    }
  }, [initialLinkCode]);

  async function handleRedeemLinkCode(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!linkCode.trim()) return;
    setRedeeming(true);
    setLinkNotice(null);
    setLinkError(null);
    try {
      const res = await redeemParentLinkCode({
        code: linkCode.trim(),
        relationship,
      });
      setLinkCode("");
      clearPendingCodeFromBrowser("link");
      onConsumeLinkCode?.();
      setLinkNotice(t.parent.linkChildSuccess);
      await onChildLinked?.(res.child.studentId);
    } catch (err) {
      setLinkError(getLocalizedErrorMessage(err, t));
    } finally {
      setRedeeming(false);
    }
  }

  return (
    <section className="parent-editorial-card rounded-2xl p-5">
      <div className="flex items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <Link2 className="h-4 w-4 text-[var(--role-primary)]" />
            <h2 className="text-sm font-semibold text-slate-900">{t.parent.linkChildTitle}</h2>
          </div>
          <p className="mt-1 text-xs text-slate-600">
            {compact ? t.parent.linkChildSubtitle : t.parent.noLinkedChildrenCompact}
          </p>
        </div>
        {onClose && (
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg px-2.5 py-1 text-xs font-medium text-slate-500 transition hover:bg-[var(--surface-hover)] hover:text-slate-800"
          >
            {t.parent.closeBindDrawerBtn}
          </button>
        )}
      </div>

      <form onSubmit={handleRedeemLinkCode} className="mt-3.5 flex flex-wrap items-center gap-2.5">
        <input
          type="text"
          value={linkCode}
          onChange={(e) => setLinkCode(e.target.value.toUpperCase())}
          placeholder={t.parent.linkCodePlaceholder}
          className="min-w-[200px] flex-1 rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-3.5 py-2 font-mono text-xs uppercase text-slate-900 focus:border-[var(--role-primary)] focus:bg-[var(--surface-input-focus)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--role-primary)] focus-visible:ring-offset-1"
        />
        <select
          value={relationship}
          onChange={(e) => setRelationship(e.target.value as "mother" | "father" | "guardian")}
          aria-label={t.parent.relationshipLabel}
          className="rounded-xl border border-[var(--surface-border)] bg-[var(--parent-card-sub)] px-3 py-2 text-xs font-medium text-slate-700"
        >
          <option value="mother">{t.parent.relMother}</option>
          <option value="father">{t.parent.relFather}</option>
          <option value="guardian">{t.parent.relGuardian}</option>
        </select>
        <button
          type="submit"
          disabled={redeeming || !linkCode.trim()}
          className="rounded-xl bg-[var(--role-primary)] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[var(--parent-accent-hover)] disabled:opacity-50"
        >
          {redeeming ? t.parent.redeemingLink : t.parent.redeemLinkButton}
        </button>
      </form>

      {linkNotice && (
        <p className="mt-2.5 inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700">
          <CheckCircle2 className="h-4 w-4" />
          {linkNotice}
        </p>
      )}
      {linkError && <p className="mt-2.5 text-xs font-medium text-rose-600">{linkError}</p>}
    </section>
  );
}
