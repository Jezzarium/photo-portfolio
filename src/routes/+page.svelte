<script lang="ts">
	import PortfolioSwitcher from '#lib/features/switcher/PortfolioSwitcher.svelte';

	let { data } = $props();
</script>

<svelte:head>
	<title>Photographs — Justin Abourjaili-Bilodeau</title>
</svelte:head>

<PortfolioSwitcher trips={data.trips} />
