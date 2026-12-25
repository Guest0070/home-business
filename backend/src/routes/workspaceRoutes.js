import { Router } from 'express';
import {
  deleteWorkspaceView, exportWorkspaceRows, getWorkspaceHistory, listWorkspaceRows, listWorkspaceTables, listWorkspaceViews, saveWorkspaceView, updateWorkspaceCell
} from '../controllers/workspaceController.js';
import { allow } from '../utils/handler.js';

const router = Router();
router.use(allow('ops.view'));
router.get('/tables', listWorkspaceTables);
router.get('/:tableKey/views', listWorkspaceViews);
router.post('/:tableKey/views', saveWorkspaceView);
router.delete('/:tableKey/views/:viewId', deleteWorkspaceView);
router.get('/:tableKey/export.csv', exportWorkspaceRows);
router.get('/:tableKey/:id/history', getWorkspaceHistory);
router.patch('/:tableKey/:id', allow('sheet.edit'), updateWorkspaceCell);
router.get('/:tableKey', listWorkspaceRows);

export default router;
