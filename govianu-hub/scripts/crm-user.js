// Govianu CRM: add an employee from the server (use it for the first admin; HR adds the rest in the CRM).
//   node scripts/crm-user.js "Name" email@govianu.com admin 'FirstPassword' [departments,comma,separated]
//   roles: employee | hr | admin     departments: sales,legal,cases,govtworks,docproject,digital,funds,execution,hrop,accounts
// Restart govianu-hub afterwards (pm2 restart govianu-hub) so the running app sees the new employee.
require('dotenv').config({ path: require('path').join(__dirname, '..', '.env'), quiet: true });
const crm = require('../lib/crm');
const [name, email, role = 'employee', password, depts = ''] = process.argv.slice(2);
try {
  const u = crm.addUser({ name, email, role, password, departments: depts.split(',').map((s) => s.trim()).filter(Boolean) });
  crm.flush();
  console.log(`Added ${u.name} <${u.email}> as ${u.role}${u.departments.length ? ' in ' + u.departments.join(', ') : ''}.`);
} catch (e) { console.error('Error:', e.message); process.exit(1); }
