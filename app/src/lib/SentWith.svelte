<script>
  // "Sent with CrewDocket" — the one quiet credit on documents a business
  // sends its customers (quote, invoice, proposal bundle, client hub).
  // It sits BELOW the business's own footer so their identity always leads,
  // never prints, and links to the public site with a source tag so signups
  // that start from a customer document can be counted.
  let { doc = 'doc' } = $props();
  const href = `https://crewdocket.com/?utm_source=customer-${doc}&utm_medium=referral&utm_campaign=sent-with`;
</script>

<p class="sent-with">
  <a {href} target="_blank" rel="noopener">Sent with <strong>CrewDocket</strong></a>
</p>

<style>
  .sent-with {
    margin: 14px 0 0;
    text-align: center;
    font-size: var(--t-xs);
    line-height: 1.4;
    letter-spacing: 0.01em;
  }
  .sent-with a {
    display: inline-block;
    padding: 6px 4px;
    color: var(--ink-3, #8a8a93);
    text-decoration: none;
  }
  .sent-with strong { font-weight: 600; }
  .sent-with a:hover { color: var(--ink-1, #3f3f46); text-decoration: underline; }
  @media print { .sent-with { display: none !important; } }
</style>
