import { useI18n } from "../../i18n/context";
import { ParentLinkChildCard } from "./ParentLinkChildCard";

export interface ParentUnlinkedGuardProps {
  onChildLinked?: (studentId: string) => Promise<void> | void;
}

export function ParentUnlinkedGuard({ onChildLinked }: ParentUnlinkedGuardProps) {
  const { t } = useI18n();

  if (onChildLinked) {
    return <ParentLinkChildCard onChildLinked={onChildLinked} />;
  }

  return (
    <section className="rounded-2xl border border-[var(--tone-warning-border)] bg-[var(--tone-warning-bg)] p-5 text-sm text-[var(--tone-warning-ink)]">
      {t.parent.noLinkedChildren}
    </section>
  );
}
