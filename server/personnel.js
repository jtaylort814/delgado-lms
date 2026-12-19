// Personnel records (drivers and office employees). The Drivers page, the Office Employees page, and the
// administrator dashboard all read through these functions so their numbers can never drift apart.
import { summarizePersonnel } from "../assets/model.js";

export function normalizePhone(value) {
  return String(value || "").replace(/\D/g, "");
}

export function mapDriver(driver) {
  return {
    id: driver.id,
    employeeId: driver.employee_id,
    name: driver.name,
    truckNumber: driver.truck_number,
    email: driver.email,
    phone: normalizePhone(driver.phone),
    status: driver.status
  };
}

export function mapOfficeEmployee(employee) {
  return {
    id: employee.id,
    employeeId: employee.employee_id,
    firstName: employee.first_name,
    lastName: employee.last_name,
    email: employee.email,
    phone: normalizePhone(employee.phone),
    jobTitle: employee.job_title,
    department: employee.department,
    hireDate: employee.hire_date
      ? (typeof employee.hire_date?.toISOString === "function"
        ? employee.hire_date.toISOString().slice(0, 10)
        : String(employee.hire_date).slice(0, 10))
      : "",
    status: employee.employment_status
  };
}

// Non-deleted driver records, exactly as shown in the Drivers directory.
export async function listDrivers(db) {
  const result = await db.query("SELECT * FROM drivers WHERE deleted_at IS NULL ORDER BY name, employee_id");
  return result.rows.map(mapDriver);
}

// Non-deleted office employee records, exactly as shown in the Office Employees directory.
export async function listOfficeEmployees(db) {
  const result = await db.query(
    "SELECT * FROM office_employees WHERE deleted_at IS NULL ORDER BY last_name, first_name, employee_id"
  );
  return result.rows.map(mapOfficeEmployee);
}

// Dashboard counts derived from the directory listings themselves (not from the users/accounts table, so
// standalone administrator accounts are never included).
export async function personnelCounts(db) {
  const [drivers, officeEmployees] = await Promise.all([listDrivers(db), listOfficeEmployees(db)]);
  return { drivers: summarizePersonnel(drivers), officeEmployees: summarizePersonnel(officeEmployees) };
}
