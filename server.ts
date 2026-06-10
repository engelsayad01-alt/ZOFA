import express from 'express';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { DatabaseService } from './src/db/dbService.js';
import { User, Product, Invoice, Customer, Supplier, Expense, Settings } from './src/types.js';

async function startServer() {
  const app = express();
  const PORT = 3000;

  // Use JSON limit of 10MB to easily accommodate image uploads as base64 logos or products
  app.use(express.json({ limit: '10mb' }));
  app.use(express.urlencoded({ limit: '10mb', extended: true }));

  // Retrieve the instance of our file-based auto-seeding/local DB
  const db = DatabaseService.getInstance();

  console.log('[Server] Registering API endpoints...');

  // --- API ENDPOINTS ---

  // Helper helper to retrieve the tenant context from the custom client header safely
  const getTenantId = (req: express.Request): string | undefined => {
    const headerVal = req.headers['x-tenant-id'];
    if (typeof headerVal === 'string' && headerVal && headerVal !== 'undefined') {
      return headerVal;
    }
    return undefined;
  };

  // --- TENANT API ENDPOINTS (Master Only) ---
  app.get('/api/tenants', (req, res) => {
    res.json(db.getTenants());
  });

  app.post('/api/tenants', (req, res) => {
    const tenant = req.body;
    if (!tenant.id) {
      tenant.id = 't_' + Date.now();
    }
    if (!tenant.createdAt) {
      tenant.createdAt = new Date().toISOString();
    }
    const saved = db.saveTenant(tenant);
    res.json({ success: true, tenant: saved });
  });

  app.delete('/api/tenants/:id', (req, res) => {
    const { id } = req.params;
    const success = db.deleteTenant(id);
    res.json({ success });
  });

  app.get('/api/tenants/:id/download', (req, res) => {
    const { id } = req.params;
    const tenants = db.getTenants();
    const t = tenants.find(x => x.id === id);
    if (!t) {
      res.status(404).json({ error: 'Tenant not found' });
      return;
    }
    const tenantDb = db.getTenantData(id);
    res.setHeader('Content-disposition', `attachment; filename=database_tenant_${id}.json`);
    res.setHeader('Content-type', 'application/json');
    res.write(JSON.stringify(tenantDb, null, 2));
    res.end();
  });

  // 1. Auth Endpoint
  app.post('/api/auth/login', (req, res) => {
    const { username, password, tenantId: requestedTenantId } = req.body;
    console.log(`[API] Login request for: ${username} (Tenant ID: ${requestedTenantId || 'Dynamic-Lookup'})`);

    if (!username || !password) {
      res.status(400).json({ success: false, error: 'Username and password are required' });
      return;
    }

    let resolvedTenantId: string | null = null;
    let user: User | undefined = undefined;

    // 1. Check if global master developer/programmer login
    if (username.toLowerCase() === 'zofa') {
      user = db.getUserByUsername(username);
      resolvedTenantId = null;
    } else if (requestedTenantId) {
      // Direct tenant ID request
      const u = db.getUserByUsername(username, requestedTenantId);
      if (u) {
        user = u;
        resolvedTenantId = requestedTenantId;
      }
    } else {
      // 2. Scan default master database first
      const masterUser = db.getUserByUsername(username);
      if (masterUser && (masterUser.password ? masterUser.password === password : password === 'password')) {
        user = masterUser;
        resolvedTenantId = null;
      } else {
        // 3. Scan all active tenants' isolated databases to find target matching credentials
        const allTenants = db.getTenants();
        for (const tenant of allTenants) {
          const u = db.getUserByUsername(username, tenant.id);
          if (u) {
            // Check password validity for this tenant candidate
            const isPassValid = u.password ? u.password === password : (password === 'password' || password === 'cashier123');
            if (isPassValid) {
              user = u;
              resolvedTenantId = tenant.id;
              break;
            }
          }
        }
      }

      // 4. Fallback: If no match found where password was valid, just find the user to let login fail on credentials rather than user-existence
      if (!user) {
        const masterUserFallback = db.getUserByUsername(username);
        if (masterUserFallback) {
          user = masterUserFallback;
          resolvedTenantId = null;
        } else {
          const allTenants = db.getTenants();
          for (const tenant of allTenants) {
            const u = db.getUserByUsername(username, tenant.id);
            if (u) {
              user = u;
              resolvedTenantId = tenant.id;
              break;
            }
          }
        }
      }
    }

    if (!user) {
      res.status(401).json({ success: false, error: 'user_not_found' });
      return;
    }

    // Dynamic password check from database
    let isValid = false;
    if (user.password) {
      isValid = password === user.password;
    } else {
      // Default fallback
      if (user.username === 'admin' && password === 'password') {
        isValid = true;
      } else if (user.username === 'cashier' && (password === 'password' || password === 'cashier123')) {
        isValid = true;
      }
    }

    if (isValid) {
      // Check if tenant subscription has expired
      if (resolvedTenantId) {
        const tenant = db.getTenants().find((t: any) => t.id === resolvedTenantId);
        if (tenant) {
          const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
          const isExpired = tenant.subscriptionType && 
                            tenant.subscriptionType !== 'unlimited' && 
                            tenant.subscriptionEndDate && 
                            today > tenant.subscriptionEndDate;
          
          if (isExpired) {
            res.status(403).json({ 
              success: false, 
              error: 'subscription_expired',
              messageAr: 'عذراً، هذا النشاط التجاري منتهي الاشتراك. يرجى مراجعة مبرمج النظام (زوفا) للتفعيل والتجديد.',
              messageEn: 'Sorry, this store subscription has expired. Please contact the administrator (Zofa) for activation.'
            });
            return;
          }
        }
      }

      res.json({
        success: true,
        user: {
          id: user.id,
          username: user.username,
          role: user.role,
          fullName: user.fullName,
          phone: user.phone || '',
          avatar: user.avatar || '',
          permissions: user.permissions
        },
        tenantId: resolvedTenantId,
        token: `mock-token-${user.role}-${Date.now()}`
      });
    } else {
      res.status(401).json({ success: false, error: 'invalid_credentials' });
    }
  });

  // 1b. User Management Endpoints
  app.get('/api/users', (req, res) => {
    const tenantId = getTenantId(req);
    res.json(db.getUsers(tenantId));
  });

  app.post('/api/users', (req, res) => {
    const tenantId = getTenantId(req);
    const user: User = req.body;
    if (!user.id) {
      user.id = 'u_' + Date.now();
    }
    const saved = db.saveUser(user, tenantId);
    res.json({ success: true, user: saved });
  });

  app.delete('/api/users/:id', (req, res) => {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const success = db.deleteUser(id, tenantId);
    res.json({ success });
  });

  // 2. Products Endpoints
  app.get('/api/products', (req, res) => {
    const tenantId = getTenantId(req);
    res.json(db.getProducts(tenantId));
  });

  app.post('/api/products', (req, res) => {
    const tenantId = getTenantId(req);
    const product: Product = req.body;
    if (!product.id) {
      product.id = 'p_' + Date.now();
    }
    const saved = db.saveProduct(product, tenantId);
    res.json({ success: true, product: saved });
  });

  app.delete('/api/products/:id', (req, res) => {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const success = db.deleteProduct(id, tenantId);
    res.json({ success });
  });

  // 3. Customers Endpoints
  app.get('/api/customers', (req, res) => {
    const tenantId = getTenantId(req);
    res.json(db.getCustomers(tenantId));
  });

  app.post('/api/customers', (req, res) => {
    const tenantId = getTenantId(req);
    const customer: Customer = req.body;
    if (!customer.id) {
      customer.id = 'c_' + Date.now();
    }
    const saved = db.saveCustomer(customer, tenantId);
    res.json({ success: true, customer: saved });
  });

  app.delete('/api/customers/:id', (req, res) => {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const success = db.deleteCustomer(id, tenantId);
    res.json({ success });
  });

  // 4. Suppliers Endpoints
  app.get('/api/suppliers', (req, res) => {
    const tenantId = getTenantId(req);
    res.json(db.getSuppliers(tenantId));
  });

  app.post('/api/suppliers', (req, res) => {
    const tenantId = getTenantId(req);
    const supplier: Supplier = req.body;
    if (!supplier.id) {
      supplier.id = 's_' + Date.now();
    }
    const saved = db.saveSupplier(supplier, tenantId);
    res.json({ success: true, supplier: saved });
  });

  app.delete('/api/suppliers/:id', (req, res) => {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const success = db.deleteSupplier(id, tenantId);
    res.json({ success });
  });

  // 5. Expenses Endpoints
  app.get('/api/expenses', (req, res) => {
    const tenantId = getTenantId(req);
    res.json(db.getExpenses(tenantId));
  });

  app.post('/api/expenses', (req, res) => {
    const tenantId = getTenantId(req);
    const expense: Expense = req.body;
    if (!expense.id) {
      expense.id = 'e_' + Date.now();
    }
    const saved = db.saveExpense(expense, tenantId);
    res.json({ success: true, expense: saved });
  });

  app.delete('/api/expenses/:id', (req, res) => {
    const tenantId = getTenantId(req);
    const { id } = req.params;
    const success = db.deleteExpense(id, tenantId);
    res.json({ success });
  });

  // 6. Invoices (Sales POS) Endpoints
  app.get('/api/invoices', (req, res) => {
    const tenantId = getTenantId(req);
    res.json(db.getInvoices(tenantId));
  });

  app.post('/api/invoices', (req, res) => {
    const tenantId = getTenantId(req);
    const invoice: Invoice = req.body;
    if (!invoice.id) {
      invoice.id = 'inv_' + Date.now();
    }
    // Generate invoice sequence No if not provided
    if (!invoice.invoiceNo) {
      const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const count = db.getInvoices(tenantId).length + 1;
      invoice.invoiceNo = `INV-${dateStr}-${String(count).padStart(3, '0')}`;
    }
    
    // Save to DB and update inventory quantities
    const saved = db.addInvoice(invoice, tenantId);
    res.json({ success: true, invoice: saved });
  });

  // 6.5. Customer Returns Endpoints
  app.get('/api/returns', (req, res) => {
    const tenantId = getTenantId(req);
    res.json(db.getCustomerReturns(tenantId));
  });

  app.post('/api/returns', (req, res) => {
    const tenantId = getTenantId(req);
    const ret = req.body;
    if (!ret.id) {
      ret.id = 'ret_' + Date.now();
    }
    if (!ret.returnNo) {
      const dateStr = new Date().toISOString().slice(0, 10).replace(/-/g, '');
      const count = db.getCustomerReturns(tenantId).length + 1;
      ret.returnNo = `RET-${dateStr}-${String(count).padStart(3, '0')}`;
    }
    const saved = db.addCustomerReturn(ret, tenantId);
    res.json({ success: true, return: saved });
  });

  // 7. Settings Endpoints
  app.get('/api/settings', (req, res) => {
    const tenantId = getTenantId(req);
    res.json(db.getSettings(tenantId));
  });

  app.post('/api/settings', (req, res) => {
    const tenantId = getTenantId(req);
    const settings: Settings = req.body;
    const saved = db.updateSettings(settings, tenantId);
    res.json({ success: true, settings: saved });
  });

  // 7.5 Global System-Wide Settings (Programmer/Developer control)
  app.get('/api/system-settings', (req, res) => {
    const tenantId = getTenantId(req);
    const globalSys = db.getSystemSettings();
    if (tenantId) {
      const tenantDb = db.getTenantData(tenantId);
      const tenantSys = tenantDb.systemSettings || {};
      res.json({ ...globalSys, ...tenantSys });
    } else {
      res.json(globalSys);
    }
  });

  app.post('/api/system-settings', (req, res) => {
    const updated = db.saveSystemSettings(req.body);
    res.json({ success: true, settings: updated });
  });

  // 8. DB Seeding Trigger
  app.post('/api/db/reset', (req, res) => {
    // Re-seed DB
    db['seedDemoData']();
    res.json({ success: true, message: 'Database reset to demo state' });
  });

  // --- VITE WEB ASSET HANDLING ---
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
    console.log('[Server] Loaded Vite dev middleware.');
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
    console.log(`[Server] Serving production static assets from ${distPath}`);
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`[Server] Server successfully booted and listening at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((error) => {
  console.error('[Server] Critical boot error:', error);
});
