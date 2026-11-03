import cors from 'cors';
import express from 'express';
import helmet from 'helmet';
import morgan from 'morgan';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import authRoutes from './routes/authRoutes.js';
import bankingRoutes from './routes/bankingRoutes.js';
import complianceRoutes from './routes/complianceRoutes.js';
import driverRoutes from './routes/driverRoutes.js';
import deliveryOrderRoutes from './routes/deliveryOrderRoutes.js';
import exportRoutes from './routes/exportRoutes.js';
import gpsRoutes from './routes/gpsRoutes.js';
import googleRoutes from './routes/googleRoutes.js';
import { factoryRoutes, mineRoutes, vehicleRoutes } from './routes/masterRoutes.js';
import paymentRoutes from './routes/paymentRoutes.js';
import reportRoutes, { dashboard, dashboardCharts, dashboardExceptions } from './routes/reportRoutes.js';
import routeRoutes from './routes/routeRoutes.js';
import tripRoutes from './routes/tripRoutes.js';
import userRoutes from './routes/userRoutes.js';
import workspaceRoutes from './routes/workspaceRoutes.js';
import { authenticate, authorize } from './middleware/auth.js';
import { errorHandler, notFound } from './middleware/errorHandler.js';

const app = express();
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const frontendDist = process.env.FRONTEND_DIST
  ? path.resolve(process.env.FRONTEND_DIST)
  : path.resolve(__dirname, '../../frontend/dist');
const serveFrontend = process.env.SERVE_FRONTEND === 'true';
const configuredOrigins = (process.env.CLIENT_ORIGIN || '')
  .split(',')
  .map((item) => item.trim())
  .filter(Boolean);

function isPrivateNetworkOrigin(origin) {
  return /^https?:\/\/(localhost|127\.0\.0\.1|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[0-1])\.\d+\.\d+)(:\d+)?$/i.test(origin);
}

app.use(helmet({
  contentSecurityPolicy: {
    directives: {
      'upgrade-insecure-requests': null
    }
  },
  strictTransportSecurity: false
}));
app.use(cors({
  credentials: true,
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    if (configuredOrigins.includes(origin) || isPrivateNetworkOrigin(origin)) {
      return callback(null, true);
    }
    return callback(new Error(`CORS blocked for origin ${origin}`));
  }
}));
app.use(express.json({ limit: '1mb' }));
app.use(morgan(process.env.NODE_ENV === 'production' ? 'combined' : 'dev'));

app.get('/health', (_req, res) => res.json({ ok: true }));
app.use('/api/auth', authRoutes);
app.use('/api/google', googleRoutes);

app.use('/api', authenticate);
app.get('/api/dashboard', authorize('admin', 'company'), dashboard);
app.get('/api/dashboard/charts', authorize('admin', 'company'), dashboardCharts);
app.get('/api/dashboard/exceptions', authorize('admin', 'company'), dashboardExceptions);
app.use('/api/users', userRoutes);
app.use('/api/drivers', driverRoutes);
app.use('/api/delivery-orders', deliveryOrderRoutes);
app.use('/api/banking', authorize('admin', 'company'), bankingRoutes);
app.use('/api/compliance', complianceRoutes);
app.use('/api/gps', gpsRoutes);
app.use('/api/exports', authorize('admin', 'company'), exportRoutes);
app.use('/api/vehicles', vehicleRoutes);
app.use('/api/mines', mineRoutes);
app.use('/api/factories', factoryRoutes);
app.use('/api/routes', routeRoutes);
app.use('/api/trips', tripRoutes);
app.use('/api/payments', authorize('admin', 'company'), paymentRoutes);
app.use('/api/reports', authorize('admin', 'company'), reportRoutes);
app.use('/api/workspace', authorize('admin', 'company'), workspaceRoutes);

if (serveFrontend) {
  app.use(express.static(frontendDist, {
    index: false,
    setHeaders(res, filePath) {
      if (filePath.includes(`${path.sep}assets${path.sep}`)) {
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
      }
    }
  }));
  app.get('*', (req, res, next) => {
    if (req.path.startsWith('/api')) return next();
    res.setHeader('Cache-Control', 'no-store');
    res.sendFile(path.join(frontendDist, 'index.html'));
  });
}

app.use(notFound);
app.use(errorHandler);

export default app;
