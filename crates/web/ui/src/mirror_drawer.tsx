import { formatDue, formatTimestampShort } from "./dates";
import { BlockerPanel, DeferBar, IceboxButton, PlanFields, ReadinessChip } from "./drawer_parts";
import { closeOverlay, openOverlay } from "./router";
import { change, type Data } from "./store";
import type { MirroredItem, MirrorPatch } from "./types";
import { ExternalIcon, GitHubIssueIcon, MarkdownPreview, Sheet } from "./ui";

interface MirrorDrawerProps {
  mirror: MirroredItem;
  data: Data;
  today: string;
  canAct: boolean;
}

export function MirrorDrawer({ mirror, data, today, canAct }: MirrorDrawerProps) {
  const patchMirror = (patch: MirrorPatch) => change({ kind: "patch-mirror", id: mirror.id, patch });
  const dueInfo = mirror.due ? formatDue(mirror.due, today) : null;

  return (
    <Sheet label={mirror.title} close={closeOverlay}>
      <div class="drawer-head">
        <span class="mirror-head-icon" aria-hidden="true">
          <GitHubIssueIcon />
        </span>
        <div class="drawer-head-meta">
          <span class="state-chip repo">
            <span class="ellipsis">{mirror.repo}</span>#{mirror.number}
          </span>
          {mirror.icebox ? <span class="state-chip">Icebox</span> : <ReadinessChip item={mirror} today={today} />}
          {dueInfo && <span class="drawer-head-text">{dueInfo.label}</span>}
          <a href={mirror.url} target="_blank" rel="noreferrer" class="drawer-ext-link">
            <span>Open on GitHub</span>
            <ExternalIcon />
          </a>
        </div>
      </div>

      <h2 class="drawer-title-readonly">{mirror.title}</h2>
      <p class="mirror-ro-hint">Title, description and status are synced from GitHub (read-only).</p>

      {canAct && !mirror.icebox && (
        <DeferBar today={today} onDefer={(date) => patchMirror({ wait_until: date })} />
      )}

      <div class="drawer-section">
        <label class="field-label">Description</label>
        {mirror.body?.trim() ? (
          <div class="notes-preview">
            <MarkdownPreview text={mirror.body} />
          </div>
        ) : (
          <p class="muted small">No description.</p>
        )}
      </div>

      <PlanFields item={mirror} projects={data.projects} today={today} canAct={canAct} onChange={patchMirror} />

      <BlockerPanel
        item={mirror}
        tasks={data.tasks}
        canAct={canAct}
        onOpenTask={(id) => openOverlay({ kind: "task", id })}
        onAdd={(blocker) => change({ kind: "add-mirror-blocker", id: mirror.id, blocker })}
        onRemove={(blocker) => change({ kind: "remove-mirror-blocker", id: mirror.id, blocker })}
      />

      <div class="drawer-footer">
        <div class="drawer-footer-actions">
          {canAct && <IceboxButton on={mirror.icebox} onToggle={() => patchMirror({ icebox: !mirror.icebox })} />}
        </div>
        <span class="drawer-created-foot">
          Updated on GitHub {formatTimestampShort(mirror.updated_at)} · Synced{" "}
          {formatTimestampShort(mirror.synced_at)}
        </span>
      </div>
    </Sheet>
  );
}
