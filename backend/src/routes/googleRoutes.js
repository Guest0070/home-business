import { Router } from 'express';
import {
  appsScriptTemplate,
  connectedSheetLogs,
  confirmConnectedSheetSync,
  createConnectedSheet,
  googleAuthUrl,
  googleOAuthCallback,
  googleStatus,
  listConnectedSheets,
  previewConnectedSheetSync,
  pushConnectedSheet
} from '../controllers/googleSheetsController.js';
import { authenticate } from '../middleware/auth.js';
import { allow } from '../utils/handler.js';

const router = Router();

router.get('/oauth/callback', googleOAuthCallback);

router.use(authenticate, allow('google.sync'));
router.get('/status', googleStatus);
router.get('/auth-url', googleAuthUrl);
router.get('/apps-script/source', appsScriptTemplate);
router.get('/connected-sheets', listConnectedSheets);
router.post('/connected-sheets/:tableKey', createConnectedSheet);
router.post('/connected-sheets/:id/push', pushConnectedSheet);
router.post('/connected-sheets/:id/preview', previewConnectedSheetSync);
router.post('/connected-sheets/:id/confirm', confirmConnectedSheetSync);
router.get('/connected-sheets/:id/logs', connectedSheetLogs);

export default router;
