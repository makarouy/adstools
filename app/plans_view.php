<?php
/* Plan cards, used on the Plans page and on the home page. */

/** What a plan has, and what it doesn't, in the order people compare them. */
function plan_features(array $p): array
{
    return [
        [plural((int)$p['daily_posts'], 'post') . ' a day', true],
        [plural((int)$p['max_accounts'], 'Facebook account') . ', all their Pages', true],
        [$p['max_photos'] ? 'Photo posts, up to ' . plural((int)$p['max_photos'], 'photo') : 'Photo posts', (bool)$p['max_photos']],
        ['Video posts', (bool)$p['can_video']], ['Reels', (bool)$p['can_reel']], ['Stories', (bool)$p['can_story']],
        ['Cards and button posts', (bool)$p['can_carousel']], ['Post later', (bool)$p['can_schedule']],
        [$p['max_rules'] ? plural((int)$p['max_rules'], 'comment reply') : 'Answer comments', (bool)$p['max_rules']], ['Live streaming', (bool)$p['can_live']],
    ];
}
/** $u is null on the home page, where the cards link to sign-up instead of buying. */
/** A color group for a plan, by its place in the price list, so every paid plan looks different. */
function plan_tier(int $id): string
{
    static $rank;
    if ($id === 1) return 'free';
    $rank ??= array_flip(array_map('intval', array_column(rows('SELECT id FROM plans WHERE id<>1 ORDER BY sort, id'), 'id')));
    return ['t2', 't3', 't0', 't1', 't4', 't5'][($rank[$id] ?? $id) % 6];
}
/** A short level name under each plan, shown in the visitor's language. */
const PLAN_LEVELS = ['Free' => 'Free forever', 'Starter' => 'Starter level', 'Basic' => 'Basic level', 'Standard' => 'Standard level', 'Premium' => 'Premium level', 'Professional' => 'Professional level', 'Enterprise' => 'Enterprise level'];
function plan_cards(array $plans, ?array $u, string $start = ''): void
{
    $mine = $u ? (int)plan_of($u)['id'] : 0;
    $paid = array_values(array_filter($plans, fn($p) => $p['price'] > 0));
    $popular = count($paid) >= 3 ? (int)$paid[intdiv(count($paid), 2)]['id'] : 0;
    $terms = [1 => '1 month', 3 => '3 months', 6 => '6 months', 12 => '12 months'];
    echo '<div class="terms" role="radiogroup" aria-label="How long">';
    foreach ($terms as $m => $l) {
        $off = $m > 1 ? (int)(cfg("disc_$m") ?? 0) : 0;
        echo '<label><input type="radio" name="months" value="', $m, '"', $m === 1 ? ' checked' : '', $u ? '' : ' form="none"', '><span>', $l, $off ? '<i>-' . $off . '%</i>' : '', '</span></label>';
    }
    echo '</div><div class="plancards">';
    foreach ($plans as $p) {
        $id = (int)$p['id'];
        $tier = plan_tier($id);
        echo '<article class="plancard ', $tier, $id === $popular ? ' popular' : '', $id === $mine ? ' mine' : '', '">';
        if ($id === $popular) echo '<span class="flag">Most popular</span>';
        if ($id === $mine) echo '<span class="minetag">Your plan</span>';
        echo '<span class="planbadge ', $tier, '">', $id === 1 ? '' : icon('star'), e($p['name']), '</span>', isset(PLAN_LEVELS[$p['name']]) ? '<small class="planlevel">' . PLAN_LEVELS[$p['name']] . '</small>' : '';
        if ($p['price'] > 0) {
            foreach ($terms as $m => $l) {
                $x = $u ? price_for($u, $p, $m) : ['full' => $p['price'] * $m, 'pay' => round($p['price'] * $m * (100 - ($m > 1 ? (int)(cfg("disc_$m") ?? 0) : 0)) / 100, 2)];
                echo '<div class="cost m', $m, '"><strong>', money($x['pay'] / $m), '</strong><span>a month</span><small>', $m > 1 ? money($x['pay']) . ' for ' . $l : 'Paid monthly', $x['pay'] < $x['full'] ? ', save ' . money($x['full'] - $x['pay']) : '', '</small></div>';
            }
        } else {
            echo '<div class="cost"><strong>$0</strong><span>forever</span><small>No card needed</small></div>';
        }
        echo '<ul>';
        foreach (plan_features($p) as [$t, $on]) echo '<li class="', $on ? 'on' : 'off', '">', icon($on ? 'check' : 'minus'), '<span>', e($t), '</span></li>';
        echo '</ul>';
        if (!$u) echo '<a class="button', $id === $popular ? ' primary' : '', '" href="', e($start), '">', $p['price'] > 0 ? 'Choose ' . e($p['name']) : 'Start free', '</a>';
        elseif ($p['price'] <= 0) echo '<span class="button ghost">', $id === $mine ? 'Your plan' : 'Free', '</span>';
        else echo '<button class="', $id === $mine ? '' : 'primary', '" name="plan" value="', $id, '">', $id === $mine ? 'Add more time' : 'Choose ' . e($p['name']), '</button>';
        echo '</article>';
    }
    echo '</div>';
}
