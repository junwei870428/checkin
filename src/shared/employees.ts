import type { Role } from './types';

export type EmpField = 'empNo' | 'name' | 'dept' | 'plant';

export const EMP_FIELDS: EmpField[] = ['empNo', 'name', 'dept', 'plant'];

export const EMP_FIELD_LABEL: Record<EmpField, string> = { empNo: '工號', name: '姓名', dept: '部門', plant: '廠別' };

export const EMP_MAX_LEN: Record<EmpField, number> = { empNo: 64, name: 64, dept: 100, plant: 64 };

export function parseEmpNo(v: unknown): string | null {
  const s = typeof v === 'string' ? v.trim() : '';
  return s && s.length <= EMP_MAX_LEN.empNo ? s : null;
}

export const IMPORT_MAX_ROWS = 5000;
export const FILE_NAME_MAX_LEN = 255;

export const EMPLOYEE_PAGE_SIZE = 300;

export interface EmployeeData {
  empNo: string;
  name: string;
  dept: string;
  plant: string;
}

export interface ImportRow extends EmployeeData {
  r: number;
}

export interface ImportBody {
  fileName: string;
  rows: ImportRow[];
}

export type ImportStatus = 'new' | 'update' | 'same' | 'error';

export type PreviewRow = ImportRow &
  (
    | { status: 'new' | 'same' }
    | { status: 'update'; prev: { name: string; dept: string; plant: string; active: boolean } }
    | { status: 'error'; errors: string[] }
  );

export interface ImportPreview {
  rows: PreviewRow[];
  deactivate: EmployeeData[];
  counts: Record<ImportStatus | 'deactivate', number>;
  activeCount: number;
}

export interface ImportResult {
  added: number;
  updated: number;
  deactivated: number;
}

export interface Employee extends EmployeeData {
  active: boolean;
  updatedAt: number;
}

export type PatchEmployeeBody = Partial<Pick<Employee, 'name' | 'dept' | 'plant' | 'active'>>;

export interface EmployeeList {
  rows: Employee[];
  total: number;
  activeCount: number;
  inactiveCount: number;
}

export interface ImportLog {
  id: string;
  createdAt: number;
  userName: string;
  fileName: string;
  added: number;
  updated: number;
  deactivated: number;
}

export const USERNAME_PATTERN = /^[A-Za-z0-9._-]{2,64}$/;
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 128;

export interface ChangePasswordBody {
  current: string;
  next: string;
}

export const USERNAME_HINT = '2 到 64 個英文字母、數字或 . _ -';

export interface UserAccount {
  id: string;
  username: string;
  name: string;
  role: Role;
  disabled: boolean;
  createdAt: number;
}

export interface CreateUserBody {
  username: string;
  name: string;
}

export type PatchUserBody = { disabled: boolean } | CreateUserBody;

export interface PasswordIssued {
  user: UserAccount;
  password: string;
}
