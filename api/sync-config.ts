import fs from 'node:fs';
import path from 'node:path';
import { getSharedAccountStore } from '../src/server/accountStore.ts';
import {
  requireAdminQrSession,
  setNoStoreSecurityHeaders,
  type HttpLikeRequest,
  type HttpLikeResponse,
} from '../src/server/httpAuth.ts';

interface SyncConfigPayload {
  webAppUrl: string;
  spreadsheetId: string;
  spreadsheetName: string;
  driveFolderId: string;
  driveFolderName: string;
  autoSyncOnChange: boolean;
  lastSyncStatus: 'idle' | 'success' | 'error';
}

function readSyncConfig(): SyncConfigPayload {
  const defaults: SyncConfigPayload = {
    webAppUrl: (process.env.GAS_WEB_APP_URL ?? '').trim(),
    spreadsheetId: (process.env.GAS_SPREADSHEET_ID ?? '').trim(),
    spreadsheetName: 'DB_SIKENDI_Mayapada_Hospital_Kuningan',
    driveFolderId: (process.env.GAS_DRIVE_FOLDER_ID ?? '').trim(),
    driveFolderName: 'Arsip_Dokumen_SIKENDI_MHKN',
    autoSyncOnChange: false,
    lastSyncStatus: 'idle',
  };

  if (defaults.webAppUrl) return defaults;

  try {
    const configPath = path.resolve(process.cwd(), 'data', 'sikendi-sync-config.json');
    if (fs.existsSync(configPath)) {
      const parsed = JSON.parse(fs.readFileSync(configPath, 'utf8')) as Partial<SyncConfigPayload>;
      return {
        ...defaults,
        webAppUrl:
          typeof parsed.webAppUrl === 'string' && parsed.webAppUrl.trim()
            ? parsed.webAppUrl.trim()
            : defaults.webAppUrl,
        spreadsheetId:
          typeof parsed.spreadsheetId === 'string' && parsed.spreadsheetId.trim()
            ? parsed.spreadsheetId.trim()
            : defaults.spreadsheetId,
        spreadsheetName:
          typeof parsed.spreadsheetName === 'string' && parsed.spreadsheetName.trim()
            ? parsed.spreadsheetName.trim()
            : defaults.spreadsheetName,
        driveFolderId:
          typeof parsed.driveFolderId === 'string' && parsed.driveFolderId.trim()
            ? parsed.driveFolderId.trim()
            : defaults.driveFolderId,
        driveFolderName:
          typeof parsed.driveFolderName === 'string' && parsed.driveFolderName.trim()
            ? parsed.driveFolderName.trim()
            : defaults.driveFolderName,
      };
    }
  } catch {
    // Non-fatal on serverless runtime
  }
  return defaults;
}

export default async function handler(req: HttpLikeRequest, res: HttpLikeResponse): Promise<void> {
  setNoStoreSecurityHeaders(res);

  const method = (req.method ?? '').toUpperCase();
  if (method === 'GET') {
    res.status(200).json({ ok: true, config: readSyncConfig() });
    return;
  }

  if (method === 'POST') {
    const claims = await requireAdminQrSession(req, res, getSharedAccountStore());
    if (!claims) return;
    res.status(200).json({
      ok: true,
      config: readSyncConfig(),
      note: 'Pada deployment Vercel, simpan GAS_WEB_APP_URL pada Environment Variables proyek Vercel agar konfigurasi permanen lintas PC.',
    });
    return;
  }

  res.status(405).json({ ok: false, error: 'Metode HTTP tidak diizinkan.' });
}
