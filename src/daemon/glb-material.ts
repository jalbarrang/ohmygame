/**
 * Gives a GLB the `materials` array the glTF spec makes optional but
 * model-viewer reads without checking (`gltf.materials.entries()`), which
 * breaks every 3D preview of such a file with "Cannot read properties of
 * undefined (reading 'entries')". Some providers return models with no
 * materials at all. The spec's default material is what those meshes already
 * render with, so adding an empty one changes nothing on screen.
 */

const GLB_MAGIC = 0x46546c67;
const JSON_CHUNK = 0x4e4f534a;
/** The JSON chunk pads to four bytes with spaces, not zeroes. */
const JSON_PADDING = 0x20;

export function ensureDefaultGlbMaterial(bytes: Uint8Array): Uint8Array {
  try {
    return withDefaultMaterial(bytes) ?? bytes;
  } catch {
    // A file this does not understand is saved exactly as it arrived.
    return bytes;
  }
}

function withDefaultMaterial(bytes: Uint8Array): Uint8Array | undefined {
  if (bytes.byteLength < 20) return;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(0, true) !== GLB_MAGIC || view.getUint32(4, true) !== 2)
    return;
  const total = view.getUint32(8, true);
  const jsonLength = view.getUint32(12, true);
  if (view.getUint32(16, true) !== JSON_CHUNK) return;
  if (total > bytes.byteLength || 20 + jsonLength > total) return;
  const json = JSON.parse(
    new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength)),
  ) as { materials?: unknown } | undefined;
  if (typeof json !== "object" || !json) return;
  if (Array.isArray(json.materials) && json.materials.length) return;
  json.materials = [{}];

  const encoded = new TextEncoder().encode(JSON.stringify(json));
  const padded = Math.ceil(encoded.byteLength / 4) * 4;
  const rest = bytes.subarray(20 + jsonLength, total);
  const rebuilt = new Uint8Array(20 + padded + rest.byteLength);
  rebuilt.set(bytes.subarray(0, 12));
  const header = new DataView(rebuilt.buffer);
  header.setUint32(8, rebuilt.byteLength, true);
  header.setUint32(12, padded, true);
  header.setUint32(16, JSON_CHUNK, true);
  rebuilt.set(encoded, 20);
  rebuilt.fill(JSON_PADDING, 20 + encoded.byteLength, 20 + padded);
  rebuilt.set(rest, 20 + padded);
  return rebuilt;
}
