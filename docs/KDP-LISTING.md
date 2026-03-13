# KDP Listing & Launch

Writing the Amazon KDP sales listing, choosing keywords and categories, handling AI content disclosure, pricing strategy, and launch playbook for books produced by auto-graph.

## KDP Listing Config File

Store all listing data in a `kdp.yaml` file in the book repo root. This keeps the sales listing version-controlled alongside the manuscript.

```yaml
# Amazon KDP listing configuration
# Reference: https://kdp.amazon.com/en_US/help/topic/G202172740

title: "Book Title"
author: "Author Name"
launch_price: 0.99
launch_royalty: 35%
permanent_price: 2.99
permanent_royalty: 70%

blurb: |
  <b>Opening hook — one punchy sentence that creates intrigue.</b><br><br>
  Setup paragraph — who, where, what's the situation.<br><br>
  Escalation — what goes wrong, what's at stake.<br><br>
  Stakes line — <b>the consequences if the protagonist fails.</b><br><br>
  <i>For fans of</i> Comp Title 1<i>,</i> Comp Title 2<i>, and</i> Comp Title 3<i>.</i>

keywords:
  - "keyword phrase slot 1"
  - "keyword phrase slot 2"
  - "keyword phrase slot 3"
  - "keyword phrase slot 4"
  - "keyword phrase slot 5"
  - "keyword phrase slot 6"
  - "keyword phrase slot 7"

categories:
  - "Fiction > Genre > Subgenre"
  - "Fiction > Genre > Subgenre"
  - "Fiction > Genre > Subgenre"

kdp_select: true
```

## Writing the Blurb

The KDP book description (blurb) is the sales page copy that appears on Amazon. It is NOT the same as the EPUB metadata description — the blurb is marketing copy, the metadata description is a neutral summary.

### Format Rules

Amazon KDP descriptions support limited HTML ([reference](https://kdp.amazon.com/en_US/help/topic/G201189630)):

| Allowed | Not allowed |
|---|---|
| `<b>`, `<i>`, `<br>`, `<h1>`-`<h6>`, `<p>`, `<ol>`, `<ul>`, `<li>` | `<div>`, `<span>`, `<a>`, `<img>`, inline styles, classes |

Maximum 4,000 characters including HTML tags.

### Structure

1. **Opening hook** (bold) — one sentence that creates immediate intrigue. This is the only line most shoppers read.
2. **Setup** — who is the protagonist, what's the situation, where are we. 2-3 sentences.
3. **Escalation** — what goes wrong. Build tension. 2-4 sentences.
4. **Stakes** (bold) — what happens if the protagonist fails. One punchy sentence.
5. **Comp titles** (italic) — "For fans of X, Y, and Z." Signals genre and tone to the right readers.

### Guidelines

- **Show, don't tell** — describe the situation, don't label the genre ("a gripping thriller" is telling; the plot description should make it obvious)
- **No genre summary paragraphs** — "A twisty psychological thriller with unreliable narrators..." is keyword-stuffing, not salesmanship. Cut it.
- **Keep it under 150 words** — Amazon shoppers scan, they don't read. Shorter blurbs with whitespace convert better.
- **Use line breaks liberally** — `<br><br>` between paragraphs. Wall-of-text blurbs lose readers.
- **Comp titles should be aspirational but credible** — pick books in your genre that readers will recognize but that aren't so massive they set impossible expectations.

## Keywords

Amazon gives you 7 backend keyword slots. Each slot can hold a phrase (multiple words count as one slot). These are not visible to readers but drive search discoverability.

### Strategy

- **Combine related terms per slot** — "psychological thriller suspense unreliable narrator" in one slot covers four search terms
- **Don't repeat words from your title or category** — Amazon already indexes those
- **Use reader language, not author language** — readers search "books about gaslighting" not "coercive control domestic fiction"
- **Include adjacent genres** — if your thriller has horror elements, include horror-adjacent terms
- **Include scenario terms** — "isolated house", "missing husband", "smart home" — readers search for situations, not craft terms

### Example Keyword Set (Psychological Thriller)

```yaml
keywords:
  - "psychological thriller suspense unreliable narrator"
  - "domestic suspense smart home AI"
  - "gaslighting manipulation thriller"
  - "surveillance technology thriller"
  - "missing husband mystery twists"
  - "isolated house thriller dark"
  - "artificial intelligence domestic noir"
```

## Categories

KDP allows 3 categories per book. Pick the two most accurate genre categories plus one adjacent category that expands your reach.

### How to Choose

1. **Primary category** — the most specific genre match (e.g., "Fiction > Thrillers & Suspense > Psychological Thrillers")
2. **Secondary category** — a related subgenre (e.g., "Fiction > Thrillers & Suspense > Domestic Thrillers")
3. **Adjacent category** — a category that captures readers who might not browse your primary genre but would enjoy the book (e.g., "Fiction > Science Fiction > High Tech" for a tech-themed thriller)

Smaller categories are easier to rank in. A #1 in "Domestic Thrillers" drives more visibility than #500 in "Thrillers."

## AI Content Disclosure

Amazon KDP requires disclosure when AI tools are used in content creation ([reference](https://kdp.amazon.com/en_US/help/topic/G200672390)). This is critical for auto-graph books.

### What to Disclose

| Component | Disclosure required | Notes |
|---|---|---|
| **Cover image** (AI-generated) | Yes — "AI-generated" | Must disclose if the cover was generated by an AI image model |
| **Manuscript text** (AI-written) | Yes — "AI-generated" | If AI wrote the prose, this is AI-generated content |
| **Manuscript text** (AI-assisted) | Yes — "AI-assisted" | If a human substantially edited AI output, it's AI-assisted |
| **Blurb / metadata** | No | Marketing copy doesn't require disclosure |

### Where to Disclose

During the KDP listing process, there is an "AI-generated content" section. Select the appropriate option for both text and images.

### Risk

Failing to disclose AI involvement can result in:
- Book removal
- Account suspension
- Loss of royalties

Always disclose. Amazon's detection is improving and the penalty for non-disclosure is far worse than any stigma from disclosure.

## Pricing Strategy

### Launch Pricing

| Phase | Price | Royalty rate | Per-sale income | When |
|---|---|---|---|---|
| Launch | $0.99 | 35% | $0.35 | Day 1 |
| Free promo | $0.00 | -- | $0.00 | When 8-10 reviews land |
| Post-promo | $0.99 | 35% | $0.35 | After free window |
| Established | $2.99 | 70% | ~$1.94 | When 15+ reviews land |

### Why $0.99 at Launch

- Lowest barrier to impulse purchases from unknown authors
- 35% royalty is low per-sale, but the goal at launch is readers and reviews, not revenue
- $2.99 is the floor for 70% royalty — move there once you have social proof (15+ reviews)

### Kindle Unlimited Income

All phases: ~$0.005 per KENP (Kindle Edition Normalized Page) read. A typical novel (~500 KENP pages) earns ~$2.50 per full read-through. KU reads are often the primary income source for genre fiction.

### KDP Select

Enrollment in KDP Select makes the book Amazon-exclusive (no other ebook stores) but enables:
- **Kindle Unlimited** access — critical for genre fiction where KU readers are the primary audience
- **Free Book Promotion** — 5 free days per 90-day enrollment period
- **Kindle Countdown Deals** — time-limited discounts with a visible countdown timer (available 30 days after enrollment)

Genre fiction (thriller, romance, sci-fi, fantasy) should almost always enroll in KDP Select. Literary fiction and non-fiction may benefit from wide distribution instead.

## Launch Playbook

A generic launch timeline for a debut self-published book with no existing audience.

### Pre-Launch (2 days before)

- [ ] Create KDP account at [kdp.amazon.com](https://kdp.amazon.com) (real name, tax info, bank details)
- [ ] Set up author email (e.g., `readers@authorname.com`) — receive-only forwarding is sufficient (Cloudflare Email Routing is free)
- [ ] Download the EPUB artifact from the GitHub Actions build
- [ ] Review in [Kindle Previewer](https://www.amazon.com/Kindle-Previewer/b?node=21381691011) — check cover, TOC, chapter breaks, copyright page, back matter
- [ ] Create KDP listing: title, author, description (from `kdp.yaml`), keywords, categories, cover image, EPUB upload, price, KDP Select enrollment
- [ ] Preview in Amazon's online previewer — final check
- [ ] Publish with release date set 2 days out

### Launch Day

- [ ] Book goes live at $0.99
- [ ] Post in self-promo-friendly communities (subreddits, author forums)
- [ ] Sign up for an ARC (Advance Review Copy) service like BookSirens (~$30-50) to get the book into the hands of genre readers who leave honest reviews

### Weeks 1-6: Review Acquisition

Without pre-existing readers, organic review acquisition takes 4-6 weeks. This is the critical patience phase.

- [ ] ARC readers start leaving reviews (1-3 weeks after receiving the book)
- [ ] Engage in genre communities organically — recommend other books, participate in discussions, mention your book only when genuinely relevant
- [ ] Monitor KDP dashboard for KU page reads and sales
- [ ] Target: 8-10 reviews before scheduling free promo days

### When 8+ Reviews Land: Free Promo Blitz

Do NOT run free days before you have reviews. Free downloads without social proof don't convert to follow-on reads or reviews.

- [ ] Schedule a Friday-Sunday free window via KDP Select Free Book Promotion
- [ ] Submit to promo sites (schedule 2-4 weeks in advance):

| Site | Cost | Min reviews | Link |
|---|---|---|---|
| Freebooksy | ~$100 | 5-10 | [freebooksy.com/for-authors](https://www.freebooksy.com/for-authors/) |
| Robin Reads | ~$50 | 5+ | [robinreads.com/for-authors](https://www.robinreads.com/for-authors/) |
| ManyBooks | Free tier | None | [manybooks.net/advertise](https://manybooks.net/advertise) |
| BookBub | Free to apply | 15+ | [bookbub.com/partners](https://www.bookbub.com/partners) |

- [ ] Post in free-ebook communities during the free window
- [ ] Price returns to $0.99 after the free window ends

### Month 2-3

- [ ] If 15+ reviews and steady KU reads: raise price to $2.99 (70% royalty)
- [ ] If momentum is slow: run remaining free promo days for a second push
- [ ] Kindle Countdown Deal becomes eligible 30 days after enrollment
- [ ] Evaluate KDP Select renewal at 90 days — auto-renews unless you opt out

### Going Wide (Optional)

If opting out of KDP Select at the 90-day mark:
- Distribute to Apple Books, Kobo, Google Play, Barnes & Noble via [Draft2Digital](https://www.draft2digital.com/)
- Purchase an ISBN from Bowker for multi-platform distribution
- See [PUBLISHING.md](PUBLISHING.md) for platform details

## Revenue Projections (90 Days)

Conservative estimates for a debut with no existing audience:

| Scenario | Free downloads | $0.99 sales | KU reads | ~Revenue |
|---|---|---|---|---|
| Modest | 500 | 50 | 100 | ~$270 |
| Good (promo sites) | 2,000 | 200 | 400 | ~$1,070 |
| Strong (BookBub) | 10,000 | 500 | 1,000 | ~$2,675 |

## Promo Budget

A minimal but effective budget:

| Item | Cost |
|---|---|
| BookSirens ARC | $30-50 |
| Freebooksy feature | ~$100 |
| Robin Reads feature | ~$50 |
| BookBub | Free (if accepted) |
| ManyBooks | Free |
| Reddit / community engagement | Free |
| **Total** | **~$200** |

## Key Rules

1. **KDP Select = Amazon exclusive.** Do not list the ebook on any other store while enrolled. Amazon will suspend your account.
2. **Free promo days**: 5 per 90-day enrollment. Use 3 with your review-backed blitz, save 2 for a second push.
3. **Countdown Deals**: Not available until 30 days after enrollment. Cannot run simultaneously with free promo.
4. **Reviews**: Never pay for reviews or offer incentives. Ask for honest reviews only. Amazon removes suspicious reviews and can ban your book.
5. **Price changes**: After changing price, wait 30 days before running a Countdown Deal.
6. **AI disclosure**: Always disclose. The penalty for non-disclosure is account-level, not book-level.
