import fs from 'node:fs';
import path from 'node:path';
import { google } from 'googleapis';
import { getDecryptedCredential, type CredentialsVaultDeps } from './credentialsVault.js';

const GOOGLE_SHEETS_SCOPES = [
  'https://www.googleapis.com/auth/spreadsheets',
  'https://www.googleapis.com/auth/drive.file',
  'https://www.googleapis.com/auth/drive',
];

export interface GoogleAuthResolution {
  auth: any;
  source: 'vault_service_account' | 'vault_oauth' | 'env_service_account' | 'local_file';
  clientEmail?: string | null;
}

export interface MissingGoogleCredentialsResult {
  ok: false;
  missingCredentials: true;
  reason: string;
  requiredProvider: 'google_workspace';
  requiredCredentials: Array<{
    credentialKey: string;
    label: string;
    howToGet: string;
  }>;
  instructionsForAdmin: string;
}

export interface CreateSpreadsheetInput {
  title: string;
  sheetName?: string;
  headers: string[];
  rows: Array<Array<string | number | boolean | null>>;
  shareWithEmail?: string;
  spreadsheetUrlOrId?: string;
}

export type GoogleSheetOperationResult =
  | {
      ok: true;
      spreadsheetId: string;
      spreadsheetUrl: string;
      title: string;
      sheetName: string;
      rowsWritten: number;
      sharedWithEmail?: string | null;
      authSource: string;
    }
  | MissingGoogleCredentialsResult
  | {
      ok: false;
      missingCredentials: false;
      error: string;
      hint?: string;
      serviceAccountEmail?: string | null;
    };

export function extractSpreadsheetId(urlOrId: string): string {
  const trimmed = String(urlOrId || '').trim();
  const match = trimmed.match(/\/spreadsheets\/d\/([a-zA-Z0-9-_]+)/);
  if (match?.[1]) return match[1];
  return trimmed;
}

export function buildMissingGoogleCredentialsResponse(reason: string): MissingGoogleCredentialsResult {
  return {
    ok: false,
    missingCredentials: true,
    reason,
    requiredProvider: 'google_workspace',
    requiredCredentials: [
      {
        credentialKey: 'google_service_account_json',
        label: 'JSON de Cuenta de Servicio de Google (Service Account)',
        howToGet:
          'En Google Cloud Console habilita "Google Sheets API" y "Google Drive API", crea una Cuenta de Servicio, genera una clave JSON y pega aquí todo el contenido del archivo .json.',
      },
    ],
    instructionsForAdmin:
      'Para crear o llenar el Google Sheet necesito las credenciales de Google (Google Sheets API y Google Drive API). Pega aquí el contenido JSON completo de tu Cuenta de Servicio de Google (Service Account) — o si prefieres que escriba en una hoja existente, pega además el enlace del Google Sheet compartido con esa cuenta. Lo guardaré cifrado de forma segura y continuaré automáticamente con tu reporte.',
  };
}

export async function resolveGoogleSheetsAuth(
  vaultOverrides?: Partial<CredentialsVaultDeps>
): Promise<GoogleAuthResolution | null> {
  // 1. Intentar Service Account desde la bóveda cifrada en Supabase
  try {
    const saCred = await getDecryptedCredential(
      'google_workspace',
      'google_service_account_json',
      vaultOverrides
    );
    if (saCred?.secret) {
      const parsed = JSON.parse(saCred.secret);
      const auth = new google.auth.GoogleAuth({
        credentials: {
          client_email: parsed.client_email,
          private_key: parsed.private_key,
        },
        scopes: GOOGLE_SHEETS_SCOPES,
      });
      return {
        auth,
        source: 'vault_service_account',
        clientEmail: parsed.client_email || null,
      };
    }
  } catch {
    // Continuar con las siguientes fuentes
  }

  // 2. Intentar OAuth2 desde la bóveda cifrada en Supabase (si el admin configuró OAuth)
  try {
    const [clientId, clientSecret, refreshToken] = await Promise.all([
      getDecryptedCredential('google_workspace', 'google_oauth_client_id', vaultOverrides),
      getDecryptedCredential('google_workspace', 'google_oauth_client_secret', vaultOverrides),
      getDecryptedCredential('google_workspace', 'google_oauth_refresh_token', vaultOverrides),
    ]);
    if (clientId?.secret && clientSecret?.secret && refreshToken?.secret) {
      const oauth2 = new google.auth.OAuth2(clientId.secret, clientSecret.secret);
      oauth2.setCredentials({ refresh_token: refreshToken.secret });
      return {
        auth: oauth2,
        source: 'vault_oauth',
        clientEmail: null,
      };
    }
  } catch {
    // Continuar con fallbacks
  }

  // 3. Fallback a variable de entorno GOOGLE_SERVICE_ACCOUNT_JSON si existe
  const envJson = (process.env.GOOGLE_SERVICE_ACCOUNT_JSON || '').trim();
  if (envJson) {
    try {
      const parsed = JSON.parse(envJson);
      if (parsed?.client_email && parsed?.private_key) {
        const auth = new google.auth.GoogleAuth({
          credentials: {
            client_email: parsed.client_email,
            private_key: parsed.private_key,
          },
          scopes: GOOGLE_SHEETS_SCOPES,
        });
        return {
          auth,
          source: 'env_service_account',
          clientEmail: parsed.client_email,
        };
      }
    } catch {
      // Ignorar JSON inválido en env
    }
  }

  // 4. Fallback a archivo local google-credentials.json si existe
  const localPath = path.resolve(process.cwd(), 'google-credentials.json');
  if (fs.existsSync(localPath)) {
    try {
      const raw = JSON.parse(fs.readFileSync(localPath, 'utf8'));
      if (raw?.client_email && raw?.private_key) {
        const auth = new google.auth.GoogleAuth({
          keyFile: localPath,
          scopes: GOOGLE_SHEETS_SCOPES,
        });
        return {
          auth,
          source: 'local_file',
          clientEmail: raw.client_email,
        };
      }
    } catch {
      // Ignorar si no es legible
    }
  }

  return null;
}

export async function createOrWriteGoogleSheet(
  input: CreateSpreadsheetInput,
  options?: {
    vaultDeps?: Partial<CredentialsVaultDeps>;
    googleClients?: { sheets: any; drive: any; authSource: string; clientEmail?: string | null };
  }
): Promise<GoogleSheetOperationResult> {
  let sheetsClient: any;
  let driveClient: any;
  let authSource = 'custom';
  let serviceAccountEmail: string | null = null;

  if (options?.googleClients) {
    sheetsClient = options.googleClients.sheets;
    driveClient = options.googleClients.drive;
    authSource = options.googleClients.authSource;
    serviceAccountEmail = options.googleClients.clientEmail || null;
  } else {
    const resolved = await resolveGoogleSheetsAuth(options?.vaultDeps);
    if (!resolved) {
      return buildMissingGoogleCredentialsResponse(
        'No hay credenciales de Google Sheets/Drive configuradas todavía.'
      );
    }
    authSource = resolved.source;
    serviceAccountEmail = resolved.clientEmail || null;
    sheetsClient = google.sheets({ version: 'v4', auth: resolved.auth });
    driveClient = google.drive({ version: 'v3', auth: resolved.auth });
  }

  const sheetTitle = String(input.sheetName || 'Reporte').trim() || 'Reporte';
  const values = [input.headers, ...input.rows];

  try {
    let spreadsheetId = input.spreadsheetUrlOrId
      ? extractSpreadsheetId(input.spreadsheetUrlOrId)
      : '';
    let spreadsheetUrl = '';
    let finalTitle = input.title;

    if (!spreadsheetId) {
      const created = await sheetsClient.spreadsheets.create({
        requestBody: {
          properties: { title: input.title },
          sheets: [{ properties: { title: sheetTitle } }],
        },
        fields: 'spreadsheetId,spreadsheetUrl,properties.title',
      });
      spreadsheetId = String(created.data.spreadsheetId || '');
      spreadsheetUrl =
        String(created.data.spreadsheetUrl || '') ||
        `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
      finalTitle = String(created.data.properties?.title || input.title);
    } else {
      const meta = await sheetsClient.spreadsheets.get({
        spreadsheetId,
        fields: 'spreadsheetId,spreadsheetUrl,properties.title,sheets.properties.title',
      });
      spreadsheetUrl =
        String(meta.data.spreadsheetUrl || '') ||
        `https://docs.google.com/spreadsheets/d/${spreadsheetId}/edit`;
      finalTitle = String(meta.data.properties?.title || input.title);
    }

    const range = `'${sheetTitle.replace(/'/g, "''")}'!A1`;
    await sheetsClient.spreadsheets.values.update({
      spreadsheetId,
      range,
      valueInputOption: 'USER_ENTERED',
      requestBody: { values },
    });

    if (input.shareWithEmail && driveClient) {
      try {
        await driveClient.permissions.create({
          fileId: spreadsheetId,
          sendNotificationEmail: false,
          requestBody: {
            type: 'user',
            role: 'writer',
            emailAddress: input.shareWithEmail.trim(),
          },
        });
      } catch {
        // Si falla el compartido automático, igual devolvemos la hoja creada
      }
    }

    return {
      ok: true,
      spreadsheetId,
      spreadsheetUrl,
      title: finalTitle,
      sheetName: sheetTitle,
      rowsWritten: input.rows.length,
      sharedWithEmail: input.shareWithEmail || null,
      authSource,
    };
  } catch (err: any) {
    const status = err?.code || err?.status || err?.response?.status;
    const msg = String(err?.message || 'Error desconocido al conectar con Google Sheets');

    if (status === 401 || /invalid_grant|unauthorized|invalid_client/i.test(msg)) {
      return buildMissingGoogleCredentialsResponse(
        `Las credenciales actuales de Google fueron rechazadas (${msg}).`
      );
    }

    if (status === 403 && /storageQuotaExceeded|quota/i.test(msg)) {
      return {
        ok: false,
        missingCredentials: false,
        error: 'La cuenta de servicio de Google no tiene cuota de Drive para crear archivos nuevos desde cero.',
        serviceAccountEmail,
        hint: serviceAccountEmail
          ? `Crea un Google Sheet vacío en tu Google Drive, compártelo como Editor con "${serviceAccountEmail}" y pásame el enlace de ese Google Sheet para llenarlo automáticamente.`
          : 'Crea un Google Sheet vacío en tu Drive, compártelo con la cuenta de servicio y pásame el enlace para escribir el reporte ahí.',
      };
    }

    if (status === 403 || /has not been used in project|disabled/i.test(msg)) {
      return {
        ok: false,
        missingCredentials: false,
        error: `Permiso denegado en Google API: ${msg}`,
        serviceAccountEmail,
        hint: 'Verifica que "Google Sheets API" y "Google Drive API" estén habilitadas en el proyecto de Google Cloud, o comparte una hoja existente con la cuenta de servicio.',
      };
    }

    return {
      ok: false,
      missingCredentials: false,
      error: msg,
      serviceAccountEmail,
    };
  }
}
