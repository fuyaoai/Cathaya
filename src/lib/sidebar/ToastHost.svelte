<!--
  ToastHost.svelte
  提示条的容器，挂在 App 根上。右下角堆叠，自动消失。
-->
<script lang="ts">
  import { fly, fade } from "svelte/transition";
  import { toasts, dismissToast } from "../stores/toast.svelte";
  import Icon from "../ui/Icon.svelte";
</script>

{#if toasts.list.length > 0}
  <div class="toast-host" role="status" aria-live="polite">
    {#each toasts.list as t (t.id)}
      <div class="toast" class:error={t.kind === "error"} in:fly={{ y: 10, duration: 160 }} out:fade={{ duration: 120 }}>
        <span class="msg">{t.message}</span>
        {#if t.action}
          <button
            class="act"
            onclick={() => {
              t.action?.run();
              dismissToast(t.id);
            }}
          >
            {t.action.label}
          </button>
        {/if}
        <button class="close" onclick={() => dismissToast(t.id)} title="关闭" aria-label="关闭">
          <Icon name="xmark" size={11} />
        </button>
      </div>
    {/each}
  </div>
{/if}

<style>
  .toast-host {
    position: fixed;
    right: 1rem;
    bottom: 2.2rem;
    z-index: 10000;
    display: flex;
    flex-direction: column;
    gap: 0.4rem;
    align-items: flex-end;
    pointer-events: none;
  }

  .toast {
    pointer-events: auto;
    display: flex;
    align-items: center;
    gap: 0.6rem;
    max-width: 420px;
    padding: 0.5rem 0.6rem 0.5rem 0.8rem;
    border-radius: 6px;
    background: var(--cathaya-surface);
    border: 1px solid var(--cathaya-border);
    box-shadow: var(--cathaya-shadow-2);
    font-size: var(--cathaya-fs-13);
    color: var(--cathaya-fg);
  }

  .toast.error {
    border-color: var(--cathaya-danger);
    color: var(--cathaya-danger);
  }

  .msg {
    flex: 1;
    min-width: 0;
  }

  .act {
    flex-shrink: 0;
    background: none;
    border: 1px solid currentColor;
    border-radius: 3px;
    padding: 0.1rem 0.45rem;
    font: inherit;
    font-size: var(--cathaya-fs-13);
    color: var(--cathaya-accent);
    cursor: pointer;
  }

  .toast.error .act {
    color: inherit;
  }

  .act:hover {
    background: var(--cathaya-border);
  }

  .close {
    flex-shrink: 0;
    display: inline-flex;
    align-items: center;
    justify-content: center;
    width: 18px;
    height: 18px;
    background: none;
    border: none;
    border-radius: 3px;
    color: var(--cathaya-muted);
    cursor: pointer;
  }

  .close:hover {
    color: var(--cathaya-fg);
  }
</style>
