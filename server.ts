import express from 'express';
import { createServer } from 'http';
import { Server } from 'socket.io';
import path from 'path';
import fs from 'fs';
import { createServer as createViteServer } from 'vite';
import {
  initialEmployees,
  initialSectors,
  initialTables,
  initialCategories,
  initialProducts,
  initialOrders,
  initialShifts,
  initialCashMovements,
  initialDailyClosures,
  initialEmployeeSessions,
} from './src/mockData';
import { Order, Table, Sector, Product, Shift, CashMovement, DailyClosure, Employee, EmployeeSession } from './src/types';

async function startServer() {
  const app = express();
  const httpServer = createServer(app);
  const PORT = 3000;

  const DATA_FILE = path.join(process.cwd(), 'pos_data_store.json');

  const loadPersistedState = () => {
    try {
      if (fs.existsSync(DATA_FILE)) {
        const raw = fs.readFileSync(DATA_FILE, 'utf-8');
        return JSON.parse(raw);
      }
    } catch (e) {
      console.error('Error al cargar pos_data_store.json:', e);
    }
    return null;
  };

  const savedState = loadPersistedState();

  app.use(express.json());

  // Allow CORS for mobile browsers and external connections
  app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, Authorization');
    res.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') {
      return res.sendStatus(200);
    }
    next();
  });

  // Socket.IO server
  const io = new Server(httpServer, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST', 'PUT', 'DELETE'],
    },
  });

  // In-memory & Persisted Server State
  let employees: Employee[] = savedState?.employees || [...initialEmployees];
  let sectors: Sector[] = savedState?.sectors || [...initialSectors];
  let tables: Table[] = savedState?.tables || [...initialTables];
  let categories = savedState?.categories || [...initialCategories];
  let products: Product[] = savedState?.products || [...initialProducts];
  let orders: Order[] = savedState?.orders || [...initialOrders];
  let shifts: Shift[] = savedState?.shifts || [...initialShifts];
  let cashMovements: CashMovement[] = savedState?.cashMovements || [...initialCashMovements];
  let dailyClosures: DailyClosure[] = savedState?.dailyClosures || [...initialDailyClosures];
  let employeeSessions: EmployeeSession[] = savedState?.employeeSessions || [...initialEmployeeSessions];
  let readyNotifications: any[] = [];

  const savePersistedState = () => {
    try {
      const data = {
        employees,
        sectors,
        tables,
        categories,
        products,
        orders,
        shifts,
        cashMovements,
        dailyClosures,
        employeeSessions,
      };
      fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2), 'utf-8');
    } catch (e) {
      console.error('Error al guardar pos_data_store.json:', e);
    }
  };

  // Force update sectors and tables to current initial layout if outdated
  if (!savedState || !savedState.sectors || savedState.sectors.some((s: any) => s.name === 'Salón Principal') || savedState.tables.length !== initialTables.length) {
    sectors = [...initialSectors];
    tables = [...initialTables];
    savePersistedState();
  }

  // Helper function to broadcast state update
  const broadcastStateUpdate = (type: string, data: any) => {
    io.emit(type, data);
  };

  const createAndBroadcastReadyNotification = (order: Order, customSummary?: string) => {
    const readyItems = order.items.filter((i) => i.status === 'listo' || i.status === 'entregado');
    const summary = customSummary || readyItems.map((i) => `${i.quantity}x ${i.productName}`).join(', ') || 'Pedido completo';
    
    const notification = {
      id: `notif-${Date.now()}-${Math.random().toString(36).substr(2, 4)}`,
      orderId: order.id,
      orderNumber: order.orderNumber,
      tableNumber: order.tableNumber,
      sectorName: order.sectorName,
      waiterId: order.waiterId,
      waiterName: order.waiterName,
      itemsReadySummary: summary,
      timestamp: new Date().toISOString(),
      read: false,
    };

    readyNotifications.unshift(notification);
    if (readyNotifications.length > 50) readyNotifications.pop();

    broadcastStateUpdate('order:ready_notification', notification);
    broadcastStateUpdate('notifications:updated', readyNotifications);
    return notification;
  };

  // REST API Routes
  app.get('/api/health', (req, res) => {
    res.json({ status: 'ok', serverTime: new Date().toISOString() });
  });

  // Get full state
  app.get('/api/state', (req, res) => {
    res.json({
      employees,
      sectors,
      tables,
      categories,
      products,
      orders,
      shifts,
      cashMovements,
      dailyClosures,
      employeeSessions,
      activeShift: shifts.find((s) => s.status === 'abierto') || null,
    });
  });

  // Track session login
  app.post('/api/sessions/login', (req, res) => {
    const { employeeId, employeeName, deviceMode } = req.body;
    if (!employeeId) {
      return res.status(400).json({ error: 'employeeId missing' });
    }

    const newSession: EmployeeSession = {
      id: `sess-${Date.now()}-${Math.random().toString(36).substring(2, 6)}`,
      employeeId,
      employeeName: employeeName || 'Empleado',
      loginAt: new Date().toISOString(),
      deviceMode: deviceMode || 'pos_pc',
    };

    employeeSessions.unshift(newSession);
    if (employeeSessions.length > 200) employeeSessions.pop();
    savePersistedState();

    broadcastStateUpdate('employee_sessions:updated', employeeSessions);
    res.json({ success: true, session: newSession });
  });

  // Track session logout
  app.post('/api/sessions/logout', (req, res) => {
    const { employeeId } = req.body;
    if (!employeeId) {
      return res.status(400).json({ error: 'employeeId missing' });
    }

    // Find the latest active session without logoutAt
    const active = employeeSessions.find((s) => s.employeeId === employeeId && !s.logoutAt);
    if (active) {
      active.logoutAt = new Date().toISOString();
      savePersistedState();
      broadcastStateUpdate('employee_sessions:updated', employeeSessions);
    }
    res.json({ success: true });
  });

  // Reset demo state if needed
  app.post('/api/state/reset', (req, res) => {
    employees = [...initialEmployees];
    sectors = [...initialSectors];
    tables = [...initialTables];
    categories = [...initialCategories];
    products = [...initialProducts];
    orders = [...initialOrders];
    shifts = [...initialShifts];
    cashMovements = [...initialCashMovements];
    dailyClosures = [...initialDailyClosures];
    employeeSessions = [...initialEmployeeSessions];

    io.emit('state:full_reset', {
      employees,
      sectors,
      tables,
      categories,
      products,
      orders,
      shifts,
      cashMovements,
      dailyClosures,
      employeeSessions,
      activeShift: shifts.find((s) => s.status === 'abierto') || null,
    });

    res.json({ success: true, message: 'Estado reseteado a valores iniciales de prueba.' });
  });

  // Save or update order (Comandas desde celular o PC)
  app.post('/api/orders', (req, res) => {
    const newOrderData: Order = req.body;
    let finalOrderToBroadcast: Order = newOrderData;
    
    // Calculate stock deductions
    newOrderData.items.forEach((item) => {
      const prod = products.find((p) => p.id === item.productId);
      if (prod && prod.stock > 0) {
        prod.stock = Math.max(0, prod.stock - item.quantity);
      }
    });

    // Check if order ID already exists
    const existingIndex = orders.findIndex((o) => o.id === newOrderData.id);
    if (existingIndex >= 0) {
      orders[existingIndex] = newOrderData;
      finalOrderToBroadcast = newOrderData;
    } else {
      // Check if table already has an active open order to append items
      const activeTableOrder = orders.find(
        (o) => o.tableId === newOrderData.tableId && o.status !== 'pagada' && o.status !== 'cancelada'
      );

      if (activeTableOrder) {
        // Append items to existing order for this table
        activeTableOrder.items = [...activeTableOrder.items, ...newOrderData.items];
        const newSubtotal = activeTableOrder.items.reduce((acc, i) => acc + i.unitPrice * i.quantity, 0);
        activeTableOrder.subtotal = newSubtotal;
        activeTableOrder.total = newSubtotal - (activeTableOrder.discount || 0);
        activeTableOrder.status = 'en_preparacion';
        if (newOrderData.kitchenNotes) {
          activeTableOrder.kitchenNotes = activeTableOrder.kitchenNotes
            ? `${activeTableOrder.kitchenNotes} | ${newOrderData.kitchenNotes}`
            : newOrderData.kitchenNotes;
        }
        finalOrderToBroadcast = activeTableOrder;
      } else {
        orders.unshift(newOrderData);
        finalOrderToBroadcast = newOrderData;
      }
    }

    // Update table status to 'ocupada'
    const tableIndex = tables.findIndex((t) => t.id === finalOrderToBroadcast.tableId);
    if (tableIndex >= 0) {
      tables[tableIndex].status = 'ocupada';
      tables[tableIndex].currentOrderId = finalOrderToBroadcast.id;
      if (!tables[tableIndex].assignedWaiterId) {
        tables[tableIndex].assignedWaiterId = finalOrderToBroadcast.waiterId;
      }
      if (!tables[tableIndex].openedAt) {
        tables[tableIndex].openedAt = finalOrderToBroadcast.openedAt;
      }
    }

    savePersistedState();

    // Broadcast changes
    broadcastStateUpdate('order:upserted', finalOrderToBroadcast);
    broadcastStateUpdate('tables:updated', tables);
    broadcastStateUpdate('products:updated', products);

    res.json({ success: true, order: finalOrderToBroadcast });
  });

  // Update order status (e.g., Pedir cuenta, Pagado, Servido)
  app.put('/api/orders/:id/status', (req, res) => {
    const { id } = req.params;
    const { status, paymentDetails, closedAt } = req.body;

    const order = orders.find((o) => o.id === id);
    if (!order) {
      return res.status(404).json({ error: 'Comanda no encontrada' });
    }

    if (status === 'lista') {
      order.status = 'lista';
      createAndBroadcastReadyNotification(order);
    } else {
      order.status = status;
    }

    if (closedAt) order.closedAt = closedAt;

    if (paymentDetails) {
      order.payments = paymentDetails.payments;
      order.paymentStatus = 'pagado_total';

      // Update active shift sales counter if open
      const activeShift = shifts.find((s) => s.status === 'abierto');
      if (activeShift) {
        activeShift.ordersCount += 1;
        activeShift.totalSalesOverall += order.total;

        paymentDetails.payments?.forEach((pay: any) => {
          if (pay.method === 'efectivo') activeShift.totalSalesEfectivo += pay.amount;
          else if (pay.method.includes('tarjeta')) activeShift.totalSalesTarjeta += pay.amount;
          else if (pay.method === 'transferencia_mp') activeShift.totalSalesTransferencia += pay.amount;
        });

        broadcastStateUpdate('shift:updated', activeShift);
      }
    }

    // If order is paid or canceled, release table
    if (status === 'pagada' || status === 'cancelada') {
      const table = tables.find((t) => t.id === order.tableId);
      if (table) {
        table.status = 'libre';
        table.currentOrderId = undefined;
        table.openedAt = undefined;
      }
      broadcastStateUpdate('tables:updated', tables);
    } else if (status === 'cuenta_pedida') {
      const table = tables.find((t) => t.id === order.tableId);
      if (table) {
        table.status = 'cuenta_pedida';
      }
      broadcastStateUpdate('tables:updated', tables);
    }

    broadcastStateUpdate('order:upserted', order);
    res.json({ success: true, order });
  });

  // Update kitchen item status (Bumper de cocina/barra)
  app.put('/api/orders/:orderId/items/:itemId/status', (req, res) => {
    const { orderId, itemId } = req.params;
    const { status } = req.body;

    const order = orders.find((o) => o.id === orderId);
    if (!order) return res.status(404).json({ error: 'Orden no encontrada' });

    const item = order.items.find((i) => i.id === itemId);
    if (!item) return res.status(404).json({ error: 'Item no encontrado' });

    item.status = status;

    if (status === 'listo') {
      createAndBroadcastReadyNotification(order, `${item.quantity}x ${item.productName}`);
    }

    // Check if all items are prepared/delivered to update overall order status
    const allKitchenItemsReady = order.items.every((i) => i.status === 'listo' || i.status === 'entregado');
    if (allKitchenItemsReady && (order.status === 'en_preparacion' || order.status === 'abierta')) {
      order.status = 'lista';
      createAndBroadcastReadyNotification(order, '¡Todo el pedido está listo!');
    }

    broadcastStateUpdate('order:upserted', order);
    res.json({ success: true, order });
  });

  // Explicitly notify waiter that order/ticket is ready
  app.post('/api/orders/:orderId/notify-ready', (req, res) => {
    const { orderId } = req.params;
    const { customSummary } = req.body;

    const order = orders.find((o) => o.id === orderId);
    if (!order) return res.status(404).json({ error: 'Comanda no encontrada' });

    order.status = 'lista';
    const notif = createAndBroadcastReadyNotification(order, customSummary);

    broadcastStateUpdate('order:upserted', order);
    res.json({ success: true, notification: notif, order });
  });

  // Clear / Dismiss Notification
  app.post('/api/notifications/:id/clear', (req, res) => {
    const { id } = req.params;
    readyNotifications = readyNotifications.filter((n) => n.id !== id);
    broadcastStateUpdate('notifications:updated', readyNotifications);
    res.json({ success: true });
  });

  app.post('/api/notifications/clear-all', (req, res) => {
    readyNotifications = [];
    broadcastStateUpdate('notifications:updated', readyNotifications);
    res.json({ success: true });
  });

  // Table management endpoints
  app.put('/api/tables/:id/status', (req, res) => {
    const { id } = req.params;
    const { status, assignedWaiterId } = req.body;

    const table = tables.find((t) => t.id === id);
    if (!table) return res.status(404).json({ error: 'Mesa no encontrada' });

    if (status) table.status = status;
    if (assignedWaiterId !== undefined) table.assignedWaiterId = assignedWaiterId;

    broadcastStateUpdate('tables:updated', tables);
    res.json({ success: true, table });
  });

  // Stock management endpoints
  app.put('/api/products/:id/stock', (req, res) => {
    const { id } = req.params;
    const { newStock } = req.body;

    const product = products.find((p) => p.id === id);
    if (!product) return res.status(404).json({ error: 'Producto no encontrado' });

    product.stock = Number(newStock);
    broadcastStateUpdate('products:updated', products);
    res.json({ success: true, product });
  });

  // Add / Edit Product
  app.post('/api/products', (req, res) => {
    const prod: Product = req.body;
    const index = products.findIndex((p) => p.id === prod.id);
    if (index >= 0) {
      products[index] = prod;
    } else {
      products.push(prod);
    }
    broadcastStateUpdate('products:updated', products);
    res.json({ success: true, product: prod });
  });

  // Delete Product (syncs in real-time to mobile devices)
  app.delete('/api/products/:id', (req, res) => {
    const { id } = req.params;
    products = products.filter((p) => p.id !== id);
    broadcastStateUpdate('products:updated', products);
    res.json({ success: true, message: 'Producto eliminado del catálogo' });
  });

  // Add / Edit Category
  app.post('/api/categories', (req, res) => {
    const cat = req.body;
    const idx = categories.findIndex((c) => c.id === cat.id);
    if (idx >= 0) {
      categories[idx] = cat;
    } else {
      categories.push(cat);
    }
    broadcastStateUpdate('categories:updated', categories);
    res.json({ success: true, category: cat });
  });

  // Delete Category
  app.delete('/api/categories/:id', (req, res) => {
    const { id } = req.params;
    categories = categories.filter((c) => c.id !== id);
    broadcastStateUpdate('categories:updated', categories);
    res.json({ success: true, message: 'Categoría eliminada' });
  });

  // Shift Management (Apertura y Cierre de Turno Individual)
  app.post('/api/shifts/open', (req, res) => {
    const { employeeId, employeeName, initialCash } = req.body;

    // Close any previous open shift
    shifts.forEach((s) => {
      if (s.status === 'abierto') {
        s.status = 'cerrado';
        s.closedAt = new Date().toISOString();
      }
    });

    const newShift: Shift = {
      id: `shf-${Date.now()}`,
      employeeId,
      employeeName,
      openedAt: new Date().toISOString(),
      initialCash: Number(initialCash),
      totalSalesEfectivo: 0,
      totalSalesTarjeta: 0,
      totalSalesTransferencia: 0,
      totalSalesOverall: 0,
      ordersCount: 0,
      status: 'abierto',
    };

    shifts.unshift(newShift);
    broadcastStateUpdate('shift:updated', newShift);
    broadcastStateUpdate('shifts:list_updated', shifts);

    res.json({ success: true, shift: newShift });
  });

  app.post('/api/shifts/close', (req, res) => {
    const { shiftId, actualCashCounted, notes } = req.body;

    const shift = shifts.find((s) => s.id === shiftId);
    if (!shift) return res.status(404).json({ error: 'Turno no encontrado' });

    shift.closedAt = new Date().toISOString();
    shift.status = 'cerrado';
    shift.actualCashCounted = Number(actualCashCounted);

    // Calculate cash movements during shift
    const shiftMovements = cashMovements.filter((m) => m.shiftId === shiftId);
    const netMovements = shiftMovements.reduce((acc, curr) => {
      return curr.type === 'ingreso' ? acc + curr.amount : acc - curr.amount;
    }, 0);

    shift.expectedCash = shift.initialCash + shift.totalSalesEfectivo + netMovements;
    shift.difference = shift.actualCashCounted - shift.expectedCash;
    if (notes) shift.notes = notes;

    broadcastStateUpdate('shift:updated', shift);
    broadcastStateUpdate('shifts:list_updated', shifts);

    res.json({ success: true, shift });
  });

  // Cash movement (gasto caja chica o ingreso manual)
  app.post('/api/cash-movements', (req, res) => {
    const movement: CashMovement = {
      id: `mov-${Date.now()}`,
      timestamp: new Date().toISOString(),
      ...req.body,
    };
    cashMovements.unshift(movement);
    broadcastStateUpdate('cash_movements:updated', cashMovements);
    res.json({ success: true, movement });
  });

  // Daily Closure (Cierre Z Total del Día)
  app.post('/api/daily-closures', (req, res) => {
    const { closedByEmployeeName, date } = req.body;

    // Filter paid orders for this date
    const todayOrders = orders.filter((o) => o.status === 'pagada');
    
    let totalRevenue = 0;
    const salesByMethod: Record<string, number> = {
      efectivo: 0,
      tarjeta_debito: 0,
      tarjeta_credito: 0,
      transferencia_mp: 0,
    };
    const salesByCategory: Record<string, number> = {};
    const salesByWaiter: Record<string, number> = {};

    todayOrders.forEach((ord) => {
      totalRevenue += ord.total;

      // Method breakdown
      ord.payments?.forEach((p) => {
        salesByMethod[p.method] = (salesByMethod[p.method] || 0) + p.amount;
      });

      // Waiter breakdown
      salesByWaiter[ord.waiterName] = (salesByWaiter[ord.waiterName] || 0) + ord.total;

      // Category breakdown
      ord.items.forEach((itm) => {
        const prod = products.find((p) => p.id === itm.productId);
        if (prod) {
          const cat = categories.find((c) => c.id === prod.categoryId);
          const catName = cat ? cat.name : 'Otros';
          salesByCategory[catName] = (salesByCategory[catName] || 0) + (itm.unitPrice * itm.quantity);
        }
      });
    });

    const closure: DailyClosure = {
      id: `cls-${date}-${Date.now()}`,
      date,
      closedAt: new Date().toISOString(),
      closedByEmployeeName,
      totalRevenue,
      totalOrders: todayOrders.length,
      salesByMethod: salesByMethod as any,
      salesByCategory,
      salesByWaiter,
      shiftsIncludedCount: shifts.length,
      discountsTotal: 0,
      netProfitEst: totalRevenue * 0.62, // Estimated margin
    };

    dailyClosures.unshift(closure);
    broadcastStateUpdate('daily_closures:updated', dailyClosures);

    res.json({ success: true, closure });
  });

  // Employee CRUD & PIN validation
  app.post('/api/employees', (req, res) => {
    const emp: Employee = req.body;
    const idx = employees.findIndex((e) => e.id === emp.id);
    if (idx >= 0) {
      employees[idx] = emp;
    } else {
      employees.push(emp);
    }
    savePersistedState();
    broadcastStateUpdate('employees:updated', employees);
    res.json({ success: true, employee: emp });
  });

  app.delete('/api/employees/:id', (req, res) => {
    const { id } = req.params;
    employees = employees.filter((e) => e.id !== id);
    savePersistedState();
    broadcastStateUpdate('employees:updated', employees);
    res.json({ success: true, message: 'Empleado eliminado con éxito' });
  });

  // Socket.IO event listeners
  io.on('connection', (socket) => {
    console.log('Cliente WebSocket conectado:', socket.id);

    // Send initial full state to newly connected client
    socket.emit('state:init', {
      employees,
      sectors,
      tables,
      categories,
      products,
      orders,
      shifts,
      cashMovements,
      dailyClosures,
      activeShift: shifts.find((s) => s.status === 'abierto') || null,
    });

    socket.on('disconnect', () => {
      console.log('Cliente WebSocket desconectado:', socket.id);
    });
  });

  // Vite Integration
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
    app.use('*', async (req, res, next) => {
      if (req.originalUrl.startsWith('/api')) {
        return res.status(404).json({ error: 'Ruta API no encontrada' });
      }
      try {
        const url = req.originalUrl;
        let template = fs.readFileSync(path.resolve(process.cwd(), 'index.html'), 'utf-8');
        template = await vite.transformIndexHtml(url, template);
        res.status(200).set({ 'Content-Type': 'text/html' }).end(template);
      } catch (e) {
        vite.ssrFixStacktrace(e as Error);
        next(e);
      }
    });
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.use('*', (req, res) => {
      if (req.originalUrl.startsWith('/api')) {
        return res.status(404).json({ error: 'Ruta API no encontrada' });
      }
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  // Global Error Handler to prevent server crashes and raw HTML errors
  app.use((err: any, req: express.Request, res: express.Response, next: express.NextFunction) => {
    console.error('Unhandled Server Error:', err);
    if (!res.headersSent) {
      res.status(500).json({ error: err?.message || 'Error interno del servidor' });
    }
  });

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Servidor POS para Café Bar iniciado en http://0.0.0.0:${PORT}`);
  });
}

startServer();
