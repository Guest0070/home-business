import path from 'node:path';
import { fileURLToPath } from 'node:url';
import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import { isProduction } from './config/env.js';
import { query } from './config/db.js';
import { authenticate } from './middleware/auth.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';
import { once } from './middleware/once.js';
import bankingRoutes from './modules/banking.js';
import { hireRoutes, invoiceRoutes, paymentRoutes } from './modules/billing.js';
import noticeRoutes, { sendAndroidApp } from './modules/phone.js';
import driverAppRoutes from './modules/driverApp.js';
import driverRoutes from './modules/drivers.js';
import fileRoutes from './modules/files.js';
import { challanRoutes, complianceRoutes, factoryRoutes, maintenanceRoutes, mineRoutes, routeRoutes, vehicleRoutes } from './modules/fleet.js';
import orderRoutes from './modules/orders.js';
import { boardRoutes, exportRoutes, reportRoutes, settingsRoutes } from './modules/overview.js';
import supplierRoutes from './modules/suppliers.js';
import tollRoutes from './modules/tolls.js';
import tripRoutes from './modules/trips.js';
import claimRoutes from './modules/claims.js';
import collectionRoutes from './modules/collections.js';
import paperRoutes from './modules/papers.js';
import payrollRoutes from './modules/payroll.js';
import { cashflowRoutes, planRoutes, quoteRoutes, rateRoutes } from './modules/planning.js';
import { accidentRoutes, checkRoutes, serviceRoutes, tyreRoutes } from './modules/upkeep.js';
import authRoutes, { userRoutes } from './routes/authRoutes.js';
import googleRoutes from './routes/googleRoutes.js';
import workspaceRoutes from './routes/workspaceRoutes.js';

const app = express();
const here = path.dirname(fileURLToPath(import.meta.url));
const frontendDist = process.env.FRONTEND_DIST
  ? path.resolve(here, '..', process.env.FRONTEND_DIST)
  : path.resolve(here, '../../frontend/dist');
const allowedOrigins = (process.env.CLIENT_ORIGIN || '').split(',').map((item) => item.trim()).filter(Boolean);
const privateOrigin = /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+)(:\d+)?$/i;

app.disable('x-powered-by');
// Set TRUST_PROXY=1 behind Cloudflare Tunnel or Nginx so login limits see the real visitor.
if (process.env.TRUST_PROXY) app.set('trust proxy', Number(process.env.TRUST_PROXY) || process.env.TRUST_PROXY);

app.use(helmet({
  contentSecurityPolicy: { directives: { 'upgrade-insecure-requests': null, 'img-src': ["'self'", 'data:', 'blob:'], 'frame-src': ["'self'", 'blob:'], 'frame-ancestors': ["'none'"] } },
  strictTransportSecurity: false
}));
app.use(cors((req, callback) => {
  const origin = req.headers.origin;
  const sameSite = origin && origin.replace(/^https?:\/\//, '') === req.headers.host;
  callback(null, { origin: !origin || sameSite || allowedOrigins.includes(origin) || (!isProduction && privateOrigin.test(origin)) });
}));
app.use(express.json({ limit: '1mb' }));
if (process.env.NODE_ENV !== 'test') app.use(morgan(isProduction ? ':date[iso] :method :url :status :response-time ms' : 'dev', { skip: (req) => req.path === '/health' }));

app.get('/health', async (_req, res) => {
  try {
    await query('SELECT 1');
    res.json({ ok: true, app: 'coal-tms' });
  } catch {
    res.status(503).json({ ok: false, message: 'Database is not reachable' });
  }
});
app.get('/coal-tms.apk', sendAndroidApp);
app.use('/api', (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });
app.use('/api/auth', authRoutes);
app.use('/api/google', googleRoutes);

app.use('/api', authenticate, once);
app.use('/api/board', boardRoutes);
app.use('/api/users', userRoutes);
app.use('/api/settings', settingsRoutes);
app.use('/api/trips', tripRoutes);
app.use('/api/delivery-orders', orderRoutes);
app.use('/api/vehicles', vehicleRoutes);
app.use('/api/drivers', driverRoutes);
app.use('/api/mines', mineRoutes);
app.use('/api/factories', factoryRoutes);
app.use('/api/routes', routeRoutes);
app.use('/api/compliance', complianceRoutes);
app.use('/api/challans', challanRoutes);
app.use('/api/maintenance', maintenanceRoutes);
app.use('/api/payments', paymentRoutes);
app.use('/api/invoices', invoiceRoutes);
app.use('/api/hire', hireRoutes);
app.use('/api/suppliers', supplierRoutes);
app.use('/api/tolls', tollRoutes);
app.use('/api/banking', bankingRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/exports', exportRoutes);
app.use('/api/files', fileRoutes);
app.use('/api/me', driverAppRoutes);
app.use('/api/notices', noticeRoutes);
app.use('/api/claims', claimRoutes);
app.use('/api/collections', collectionRoutes);
app.use('/api/papers', paperRoutes);
app.use('/api/salaries', payrollRoutes);
app.use('/api/plan', planRoutes);
app.use('/api/rates', rateRoutes);
app.use('/api/quotes', quoteRoutes);
app.use('/api/cashflow', cashflowRoutes);
app.use('/api/tyres', tyreRoutes);
app.use('/api/service', serviceRoutes);
app.use('/api/checks', checkRoutes);
app.use('/api/accidents', accidentRoutes);
app.use('/api/workspace', workspaceRoutes);
app.use('/api', notFound);

if (process.env.SERVE_FRONTEND === 'true') {
  app.use(express.static(frontendDist, {
    index: false,
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    }
  }));
  app.get('*', (_req, res) => {
    // Checked on every visit, but kept, so the phone app can still open where there is no signal.
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(frontendDist, 'index.html'), { cacheControl: false });
  });
}
app.use(notFound);
app.use(errorHandler);

export default app;
