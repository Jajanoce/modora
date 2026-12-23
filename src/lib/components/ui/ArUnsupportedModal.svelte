<script lang="ts">
	import { Icon } from '$lib/components/ui';
	import ModalFrame from './ModalFrame.svelte';

	interface Props {
		onclose: () => void;
	}

	let { onclose }: Props = $props();
</script>

<ModalFrame open={true} size="sm" title="AR mode requirements" description="Devices and browsers that support augmented reality." panelClass="ar-dialog" focusClose onCancel={onclose}>
	<div class="ar-ico"><Icon name="cube" size={22} /></div>
	<h2 class="modal-title ar-title">See her in your space</h2>
	<p class="ob-lead">AR mode puts your companion right on your floor: walk around her, move her wherever you like, and resize her with a pinch. It just needs a browser that speaks WebXR.</p>
	<div class="ar-devices">
		<div class="ar-device"><span>Android phone or tablet</span><span class="tagchip">Chrome</span></div>
		<div class="ar-device"><span>Meta Quest</span><span class="tagchip">Headset browser</span></div>
	</div>
	<p class="field-hint">iPhones don't support WebXR yet: open this page on one of the devices above and the AR button lights up automatically.</p>
	<button class="btn-primary btn-block" type="button" onclick={onclose}>Got it</button>
</ModalFrame>
