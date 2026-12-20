import { expect, test } from '@playwright/test';
import { mockToken } from './session-fixtures.js';

const email = 'recovery@example.com';
const token = 'R'.repeat(43);

test('sign-in form exposes browser credential roles and keyboard submission', async ({ page }) => {
  let login;
  await page.route('**/api/auth/login', async route => {
    login = route.request().postDataJSON();
    await route.fulfill({ json: { token: mockToken(), user: { email } } });
  });
  await page.route('**/api/expenses', route => route.fulfill({ json: [] }));
  await page.goto('/');
  const username = page.getByLabel('Email address');
  const password = page.getByLabel('Password', { exact: true });
  await expect(username).toHaveAttribute('name', 'username');
  await expect(username).toHaveAttribute('autocomplete', 'username');
  await expect(password).toHaveAttribute('name', 'password');
  await expect(password).toHaveAttribute('autocomplete', 'current-password');
  await expect(password.locator('xpath=ancestor::form')).toHaveAttribute('method', 'post');
  await page.getByRole('button', { name: 'Show password' }).click();
  await expect(password).toHaveAttribute('type', 'text');
  await page.getByRole('button', { name: 'Hide password' }).click();
  await expect(password).toHaveAttribute('type', 'password');
  await username.fill(email);
  await password.fill('synthetic-browser-password');
  await password.press('Enter');
  await expect(page.getByRole('button', { name: 'Sign out' })).toBeVisible();
  expect(login.email).toBe(email);
  expect(login.password === 'synthetic-browser-password').toBe(true);
});

test('forgot-password sends an unauthenticated request and gives a neutral result', async ({ page }) => {
  let authorization;
  await page.route('**/api/auth/forgot-password', async route => {
    authorization = route.request().headers().authorization;
    expect(route.request().postDataJSON()).toEqual({ email });
    await route.fulfill({ status: 202 });
  });
  await page.goto('/');
  await page.getByRole('button', { name: 'Forgot password?' }).click();
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Send reset link' }).click();
  await expect(page.getByRole('status')).toContainText('If an account matches');
  expect(authorization).toBeUndefined();
});

test('reset removes the proof from the URL and sends it only in the request body', async ({ page }) => {
  let submitted = false;
  await page.route('**/api/auth/reset-password', async route => {
    expect(route.request().url()).not.toContain(token);
    expect(route.request().headers().authorization).toBeUndefined();
    expect(route.request().postDataJSON().token).toBe(token);
    submitted = true;
    await route.fulfill({ status: 204 });
  });
  await page.goto('/#reset-password=' + token);
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  expect(new URL(page.url()).hash).toBe('');
  await page.getByLabel('New password', { exact: true }).fill('synthetic-new-password');
  await page.getByLabel('Confirm password', { exact: true }).fill('synthetic-new-password');
  await page.getByRole('button', { name: 'Reset password', exact: true }).click();
  await expect(page.getByRole('status')).toContainText('Password updated');
  expect(submitted).toBe(true);
  expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain(token);
});
