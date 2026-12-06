import { normalizePhone } from '../config/settings.js';

export class MarwaBackendError extends Error {
  constructor(message) {
    super(message);
    this.name = 'MarwaBackendError';
  }
}

export function calculateBillTotal(bill) {
  const amount = Number(bill?.amount || 0);
  const elecWater = Number(bill?.elecWater || 0);
  const discount = Number(bill?.discount || 0);
  return amount + elecWater - discount;
}

export function calculateBillOutstanding(bill) {
  const paid = Number(bill?.paidAmount || 0);
  return calculateBillTotal(bill) - paid;
}

export function formatInr(value) {
  const num = Number(value || 0);
  const rounded = Math.round(num);
  if (Math.abs(num - rounded) < 0.005) {
    return `Rs. ${rounded.toLocaleString('en-IN')}`;
  }
  return `Rs. ${num.toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

export class MarwaReadOnlyClient {
  constructor({ apiUrl, bypassSecret = '', fetchImpl = fetch, timeoutMs = 15000 }) {
    this.apiUrl = apiUrl;
    this.bypassSecret = bypassSecret;
    this.fetchImpl = fetchImpl;
    this.timeoutMs = timeoutMs;
  }

  async fetchPortfolio() {
    const headers = { Accept: 'application/json' };
    if (this.bypassSecret) {
      headers['x-vercel-protection-bypass'] = this.bypassSecret;
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    let res;
    try {
      res = await this.fetchImpl(this.apiUrl, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
    } catch (err) {
      throw new MarwaBackendError(`Failed to reach Marwa backend: ${err.message}`);
    } finally {
      clearTimeout(timer);
    }

    if (!res.ok) {
      throw new MarwaBackendError(`Marwa backend returned HTTP ${res.status}`);
    }

    let payload;
    try {
      payload = await res.json();
    } catch {
      throw new MarwaBackendError('Marwa backend returned invalid JSON');
    }

    if (!payload || payload.ok !== true) {
      throw new MarwaBackendError('Marwa backend reported unconfigured or error state');
    }

    const data = payload.data || {};
    return {
      tenants: Array.isArray(data.tenants) ? data.tenants : [],
      bills: Array.isArray(data.bills) ? data.bills : [],
      expenses: Array.isArray(data.expenses) ? data.expenses : [],
      updatedAt: data.updatedAt || null,
    };
  }

  findTenantsByPhone(portfolio, senderPhone) {
    const norm = normalizePhone(senderPhone);
    if (!norm || norm.length < 7) return [];
    return portfolio.tenants.filter((t) => {
      const tPhone = normalizePhone(t?.phone);
      return Boolean(tPhone && tPhone === norm);
    });
  }

  getTenantBills(portfolio, tenant) {
    const tName = String(tenant?.name || '').trim().toLowerCase();
    const tUnit = String(tenant?.unit || '').trim().toLowerCase();
    const tBuilding = String(tenant?.building || '').trim().toLowerCase();
    if (!tName) return [];

    return portfolio.bills.filter((b) => {
      const bName = String(b?.tenant || '').trim().toLowerCase();
      const bUnit = String(b?.unit || '').trim().toLowerCase();
      const bBuilding = String(b?.building || '').trim().toLowerCase();
      return (
        bName === tName &&
        (!tUnit || !bUnit || bUnit === tUnit) &&
        (!tBuilding || !bBuilding || bBuilding === tBuilding)
      );
    });
  }

  calculateTenantOutstanding(bills) {
    return bills.reduce((sum, b) => sum + calculateBillOutstanding(b), 0);
  }

  buildAdminSummary(portfolio) {
    const activeTenants = portfolio.tenants.filter((t) => t?.status === 'active');
    const collected = portfolio.bills.reduce((s, b) => s + Number(b?.paidAmount || 0), 0);
    const outstanding = portfolio.bills.reduce((s, b) => s + calculateBillOutstanding(b), 0);
    const expensesTotal = portfolio.expenses.reduce((s, e) => s + Number(e?.amount || 0), 0);

    const buildings = {};
    for (const bldg of ['Kidaren New', 'Kidaren Old', 'Mahe']) {
      const bActive = activeTenants.filter((t) => t?.building === bldg).length;
      const bBills = portfolio.bills.filter((b) => b?.building === bldg);
      const bCollected = bBills.reduce((s, b) => s + Number(b?.paidAmount || 0), 0);
      const bPending = bBills.reduce((s, b) => s + Math.max(0, calculateBillOutstanding(b)), 0);
      buildings[bldg] = {
        activeTenants: bActive,
        collected: bCollected,
        outstanding: bPending,
      };
    }

    return {
      totalTenants: portfolio.tenants.length,
      activeTenants: activeTenants.length,
      totalBills: portfolio.bills.length,
      collected,
      outstanding,
      expensesTotal,
      buildings,
    };
  }

  findTenantsByName(portfolio, query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return [];
    return portfolio.tenants.filter((t) =>
      String(t?.name || '').toLowerCase().includes(q)
    );
  }

  getBuildingStatement(portfolio, buildingName) {
    const q = String(buildingName || '').trim().toLowerCase();
    const matchedName = ['Kidaren New', 'Kidaren Old', 'Mahe'].find(
      (b) => b.toLowerCase() === q || b.toLowerCase().includes(q)
    );
    if (!matchedName) return null;

    const tenants = portfolio.tenants.filter((t) => t?.building === matchedName);
    const activeTenants = tenants.filter((t) => t?.status === 'active');
    const bills = portfolio.bills.filter((b) => b?.building === matchedName);
    const expenses = portfolio.expenses.filter((e) => e?.property === matchedName);

    const totalBilled = bills.reduce((s, b) => s + calculateBillTotal(b), 0);
    const totalCollected = bills.reduce((s, b) => s + Number(b?.paidAmount || 0), 0);
    const totalPending = bills.reduce((s, b) => s + Math.max(0, calculateBillOutstanding(b)), 0);
    const totalExpenses = expenses.reduce((s, e) => s + Number(e?.amount || 0), 0);

    return {
      building: matchedName,
      totalTenants: tenants.length,
      activeTenants: activeTenants.length,
      billCount: bills.length,
      totalBilled,
      totalCollected,
      totalPending,
      totalExpenses,
      netBalance: totalCollected - totalExpenses,
      recentBills: bills.slice(-8),
      allBills: bills,
    };
  }
}
