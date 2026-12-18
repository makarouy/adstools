<?php
/*
 * Staff roles. A customer has no role. Every admin page and action checks one permission.
 * Owner: everything, and the only one who can give roles.
 */
const ROLES = [
    'owner' => 'Owner',
    'admin' => 'Admin',
    'finance' => 'Finance',
    'support' => 'Support',
];
const PERMS = [
    'stats' => 'See the Overview numbers',
    'users_view' => 'See users and their details',
    'users_plans' => 'Give gifts, days, plans and discounts',
    'users_manage' => 'Edit details, reset passwords, block, see the site as them',
    'users_delete' => 'Delete users',
    'payments' => 'Approve payments, make invoices, see the payment log',
    'plans' => 'Change plans and discount codes',
    'settings' => 'Change functions, home page and site settings',
    'secrets' => 'Change the Facebook app, payment methods, email and server',
    'log' => 'See the activity log',
    'storage' => 'See every stored file, delete files, and set the automatic cleanup',
    'roles' => 'Give and remove staff roles',
];
const ROLE_PERMS = [
    'owner' => ['stats', 'users_view', 'users_plans', 'users_manage', 'users_delete', 'payments', 'plans', 'settings', 'secrets', 'log', 'roles', 'storage'],
    'admin' => ['stats', 'users_view', 'users_plans', 'users_manage', 'users_delete', 'payments', 'plans', 'settings', 'log', 'storage'],
    'finance' => ['stats', 'users_view', 'users_plans', 'payments'],
    'support' => ['users_view', 'users_plans', 'users_manage', 'log'],
];
/** The permission each admin room needs. */
const ROOM_PERM = [
    'overview' => 'stats', 'functions' => 'settings', 'users' => 'users_view', 'orders' => 'payments', 'paylog' => 'payments',
    'plans' => 'plans', 'coupons' => 'plans', 'home' => 'settings', 'general' => 'settings', 'legal' => 'settings', 'roles' => 'users_view',
    'facebook' => 'secrets', 'payment' => 'secrets', 'email' => 'secrets', 'server' => 'secrets', 'storage' => 'storage', 'log' => 'log',
];

function role_of(?array $u): string
{
    if (!$u || empty($u['is_admin'])) return '';
    return isset(ROLES[$u['role'] ?? '']) ? $u['role'] : 'owner';   // older admins without a role are owners
}
function can(?array $u, string $perm): bool { return in_array($perm, ROLE_PERMS[role_of($u)] ?? [], true); }
function need(array $u, string $perm): void { if (!can($u, $perm)) throw new UserError('Your role can’t do this. Ask the owner.'); }
function role_badge(array $u): string { $r = role_of($u); return $r ? '<span class="badge role r-' . $r . '">' . ROLES[$r] . '</span>' : ''; }
