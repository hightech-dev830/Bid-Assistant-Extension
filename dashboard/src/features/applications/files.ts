import { trackerApi } from '../../api/tracker';
import { saveBlob } from '../../api/client';

function toBlob(b64: string, mime: string) {
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new Blob([bytes], { type: mime });
}

/** Opens a PDF in a new tab, downloads anything else. The tab opens at once so the browser does not block it. */
export async function openFile(id: number, kind: string) {
  const pdf = kind.endsWith('_pdf');
  const tab = pdf ? window.open('', '_blank') : null;
  try {
    const f = await trackerApi.file(id, kind);
    const blob = toBlob(f.b64, f.mime);
    if (tab) tab.location.href = URL.createObjectURL(blob);
    else saveBlob(blob, f.filename);
  } catch (e) {
    tab?.close();
    window.alert(e instanceof Error ? e.message : 'The file could not be opened.');
  }
}
