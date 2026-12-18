<script lang="ts">
	import PhotoViewer from '#lib/features/viewer/PhotoViewer.svelte';

	let { data } = $props();
	let { trip, photo, index, prev, next } = $derived(data);
</script>

<svelte:head>
	<title>{photo.title} — {trip.name}</title>
</svelte:head>

{#key trip.slug}
	<PhotoViewer {trip} {photo} {index} {prev} {next} />
{/key}
