import { useState } from "preact/hooks";
import { del, post } from "./api";
import { ago } from "./dates";
import { closeOverlay, openOverlay } from "./router";
import type { Device } from "./types";
import { AutoFocusInput, Button, Confirm, EyeIcon, PenIcon, Seg, Sheet, toastOk } from "./ui";

interface DevicesPageProps {
  devices: Device[];
  currentDeviceId: string | undefined;
  canAct: boolean;
  adding: boolean;
  onChanged: () => Promise<void>;
}

export function DevicesPage({ devices, currentDeviceId, canAct, adding, onChanged }: DevicesPageProps) {
  const [code, setCode] = useState("");
  const [name, setName] = useState("");
  const [access, setAccess] = useState<"rw" | "ro">("rw");

  async function approve() {
    const trimmed = code.trim();
    if (!trimmed) return;
    await post("/api/devices/approve", {
      code: trimmed,
      name: name.trim() || null,
      acts: access === "rw",
    });
    setCode("");
    setName("");
    setAccess("rw");
    closeOverlay();
    await onChanged();
    toastOk("Device approved");
  }

  async function revoke(id: string) {
    await del(`/api/devices/${id}`);
    if (id === currentDeviceId) {
      window.location.assign("/");
      return;
    }
    await onChanged();
    toastOk("Device revoked");
  }

  return (
    <div class="devices-page">
      <div class="section-head">
        <h2>Signed-in devices</h2>
        {canAct && (
          <Button class="primary" onClick={() => openOverlay({ kind: "add-device" })}>
            Add a device
          </Button>
        )}
      </div>
      <p class="section-note">
        Every browser pairs with a passkey. Read-only devices can browse tasks and views without making changes.
      </p>

      <div class="panel">
        {devices.map((device) => {
          const isCurrent = device.id === currentDeviceId;
          const accessLabel = device.acts ? "Reads and acts" : "Read-only";
          return (
            <div class="line" key={device.id}>
              <div class="line-text">
                <span class="line-title">
                  <span class="line-name">{device.name}</span>
                  {isCurrent && <span class="here" role="img" aria-label="This device" title="This device" />}
                </span>
                <span class="line-detail">Active {ago(device.created_at)}</span>
              </div>
              <div class="line-end">
                <span class="mark" role="img" aria-label={accessLabel} title={accessLabel}>
                  {device.acts ? <PenIcon /> : <EyeIcon />}
                </span>
                {canAct && <Confirm onClick={() => revoke(device.id)}>Revoke</Confirm>}
              </div>
            </div>
          );
        })}
      </div>

      {adding && (
        <Sheet label="Add a device" close={closeOverlay}>
          <h2 class="sheet-heading">Add a device</h2>
          <p class="sheet-text">
            Enter the 8-character code shown on the new browser to let it register a passkey.
          </p>
          <div class="field">
            <label class="field-label">Approval code</label>
            <AutoFocusInput
              type="text"
              class="field-input code-input"
              placeholder="XXXX YYYY"
              value={code}
              onInput={(e) => setCode(e.currentTarget.value)}
            />
          </div>
          <div class="field">
            <label class="field-label">Device name (optional)</label>
            <input
              type="text"
              class="field-input"
              placeholder="e.g. Phone, Work laptop"
              value={name}
              onInput={(e) => setName(e.currentTarget.value)}
            />
          </div>
          <div class="field">
            <label class="field-label">Access</label>
            <Seg<"rw" | "ro">
              label="Device access"
              options={[
                ["rw", "Reads and acts"],
                ["ro", "Read-only"],
              ]}
              value={access}
              onChange={setAccess}
            />
          </div>
          <div class="sheet-actions">
            <Button class="primary" disabled={!code.trim()} onClick={approve}>
              Approve device
            </Button>
          </div>
        </Sheet>
      )}
    </div>
  );
}
