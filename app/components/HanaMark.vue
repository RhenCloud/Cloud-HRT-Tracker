<script setup lang="ts">
/**
 * The brand mark: a single-colour line drawing of a vial, 24px grid.
 *
 * Replaces the legacy 36px pixel-art vial, whose colours were hardcoded
 * (#e06a86 pink, #8e5cc7 purple) and whose <title> still said "Kira". One
 * stroke weight, `currentColor`, so it follows the theme and never fights
 * the surface it sits on.
 */
</script>

<template>
    <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        stroke-width="1.5"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
    >
        <!-- cap -->
        <path d="M9 3h6" />
        <path d="M10 3v3" />
        <path d="M14 3v3" />
        <!-- body -->
        <path d="M8.5 6h7v12.5a1.5 1.5 0 0 1-1.5 1.5h-4a1.5 1.5 0 0 1-1.5-1.5V6Z" />
        <!-- liquid level -->
        <path d="M8.5 13.5c1.2.9 2.3-.6 3.5 0s2.3.6 3.5 0" />
    </svg>
</template>
