import { Router } from 'express';
import {
  createSheetSyncJob,
  deleteWorkspaceView,
  exportWorkspaceRows,
  getAutomationBlueprint,
  getSheetsStatus,
  getWorkspaceHistory,
  getWorkspaceInsights,
  listWorkspaceRows,
  listWorkspaceTables,
  listWorkspaceViews,
  saveWorkspaceView,
  updateWorkspaceCell
} from '../controllers/workspaceController.js';

const router = Router();

router.get('/tables', listWorkspaceTables);
router.get('/insights', getWorkspaceInsights);
router.get('/sheets/status', getSheetsStatus);
router.post('/sheets/jobs', createSheetSyncJob);
router.get('/automation/blueprint', getAutomationBlueprint);
router.get('/:tableKey/views', listWorkspaceViews);
router.post('/:tableKey/views', saveWorkspaceView);
router.delete('/:tableKey/views/:viewId', deleteWorkspaceView);
router.get('/:tableKey/export.csv', exportWorkspaceRows);
router.get('/:tableKey/:id/history', getWorkspaceHistory);
router.patch('/:tableKey/:id', updateWorkspaceCell);
router.get('/:tableKey', listWorkspaceRows);

export default router;
