import { render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import LoginPage from './LoginPage';

vi.mock('./auth', () => ({
  useAuth: () => ({ login: vi.fn(async () => undefined), me: null, isLoading: false }),
}));

describe('LoginPage', () => {
  it('renders Arabic login form', () => {
    render(<MemoryRouter><LoginPage /></MemoryRouter>);
    expect(screen.getByText('نظام إدارة محل الملابس')).toBeTruthy();
    expect(screen.getByText('اسم المستخدم')).toBeTruthy();
    expect(screen.getByRole('button')).toBeTruthy();
  });
});
