import { describe, it, expect } from 'vitest'
import { parseWxr } from '../../shared/lib/wxr-parser'
import { buildWordPressMenus, buildWordPressRedirects, resolveWordPressItemSlugs } from '../../shared/lib/wordpress-import'

const SAMPLE_WXR = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:wp="http://wordpress.org/export/1.2/" xmlns:content="http://purl.org/rss/1.0/modules/content/" xmlns:excerpt="http://wordpress.org/export/1.2/excerpt/" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
  <wp:author>
    <wp:author_login><![CDATA[alice]]></wp:author_login>
    <wp:author_email><![CDATA[alice@example.com]]></wp:author_email>
    <wp:author_display_name><![CDATA[Alice Smith]]></wp:author_display_name>
  </wp:author>
  <wp:category>
    <wp:category_nicename><![CDATA[news]]></wp:category_nicename>
    <wp:cat_name><![CDATA[News]]></wp:cat_name>
    <wp:category_description><![CDATA[Latest company updates]]></wp:category_description>
  </wp:category>
  <wp:tag>
    <wp:tag_slug><![CDATA[launch]]></wp:tag_slug>
    <wp:tag_name><![CDATA[Launch]]></wp:tag_name>
    <wp:tag_description><![CDATA[Product launch posts]]></wp:tag_description>
  </wp:tag>
  <wp:term>
    <wp:term_taxonomy>nav_menu</wp:term_taxonomy>
    <wp:term_slug><![CDATA[main-menu]]></wp:term_slug>
    <wp:term_name><![CDATA[Main Menu]]></wp:term_name>
  </wp:term>
  <item>
    <title>Hero Photo</title>
    <wp:post_id>10</wp:post_id>
    <wp:post_type>attachment</wp:post_type>
    <wp:attachment_url>https://old.example.com/uploads/hero.jpg</wp:attachment_url>
    <excerpt:encoded><![CDATA[Sunset over the studio]]></excerpt:encoded>
    <wp:postmeta>
      <wp:meta_key>_wp_attachment_image_alt</wp:meta_key>
      <wp:meta_value><![CDATA[Studio sunset]]></wp:meta_value>
    </wp:postmeta>
  </item>
  <item>
    <title>Hello World</title>
    <link>https://old.example.com/2024/05/12/hello-world/</link>
    <dc:creator><![CDATA[alice]]></dc:creator>
    <wp:post_id>42</wp:post_id>
    <wp:post_name>hello-world</wp:post_name>
    <wp:status>publish</wp:status>
    <wp:post_type>post</wp:post_type>
    <wp:post_date_gmt>2024-05-12 10:00:00</wp:post_date_gmt>
    <content:encoded><![CDATA[<p>Welcome!</p>]]></content:encoded>
    <wp:postmeta>
      <wp:meta_key>_yoast_wpseo_title</wp:meta_key>
      <wp:meta_value><![CDATA[Hello SEO Title]]></wp:meta_value>
    </wp:postmeta>
    <wp:postmeta>
      <wp:meta_key>_yoast_wpseo_metadesc</wp:meta_key>
      <wp:meta_value><![CDATA[Hello meta description]]></wp:meta_value>
    </wp:postmeta>
    <wp:postmeta>
      <wp:meta_key>_yoast_wpseo_focuskw</wp:meta_key>
      <wp:meta_value><![CDATA[hello]]></wp:meta_value>
    </wp:postmeta>
    <wp:postmeta>
      <wp:meta_key>reading_level</wp:meta_key>
      <wp:meta_value><![CDATA[beginner]]></wp:meta_value>
    </wp:postmeta>
    <wp:postmeta>
      <wp:meta_key>serialized_junk</wp:meta_key>
      <wp:meta_value><![CDATA[a:1:{s:1:"x";i:1;}]]></wp:meta_value>
    </wp:postmeta>
    <wp:comment>
      <wp:comment_id>100</wp:comment_id>
      <wp:comment_parent>0</wp:comment_parent>
      <wp:comment_author><![CDATA[Bob]]></wp:comment_author>
      <wp:comment_author_email>bob@example.com</wp:comment_author_email>
      <wp:comment_date_gmt>2024-05-13 12:00:00</wp:comment_date_gmt>
      <wp:comment_content><![CDATA[Great post!]]></wp:comment_content>
      <wp:comment_approved>1</wp:comment_approved>
    </wp:comment>
    <wp:comment>
      <wp:comment_id>101</wp:comment_id>
      <wp:comment_parent>100</wp:comment_parent>
      <wp:comment_author><![CDATA[Alice]]></wp:comment_author>
      <wp:comment_author_email>alice@example.com</wp:comment_author_email>
      <wp:comment_content><![CDATA[Thanks Bob!]]></wp:comment_content>
      <wp:comment_approved>1</wp:comment_approved>
    </wp:comment>
    <wp:comment>
      <wp:comment_id>102</wp:comment_id>
      <wp:comment_type>pingback</wp:comment_type>
      <wp:comment_content><![CDATA[Ping]]></wp:comment_content>
      <wp:comment_approved>1</wp:comment_approved>
    </wp:comment>
  </item>
  <item>
    <title>About</title>
    <wp:post_id>20</wp:post_id>
    <wp:post_parent>0</wp:post_parent>
    <wp:post_name>about</wp:post_name>
    <wp:status>publish</wp:status>
    <wp:post_type>page</wp:post_type>
    <content:encoded><![CDATA[<p>About us</p>]]></content:encoded>
  </item>
  <item>
    <title>Our Team</title>
    <wp:post_id>21</wp:post_id>
    <wp:post_parent>20</wp:post_parent>
    <wp:post_name>team</wp:post_name>
    <wp:status>publish</wp:status>
    <wp:post_type>page</wp:post_type>
    <content:encoded><![CDATA[<p>Team</p>]]></content:encoded>
  </item>
  <item>
    <title>Secret Post</title>
    <wp:post_id>50</wp:post_id>
    <wp:post_name>secret</wp:post_name>
    <wp:status>publish</wp:status>
    <wp:post_password>open-sesame</wp:post_password>
    <wp:post_type>post</wp:post_type>
    <content:encoded><![CDATA[<p>Secret</p>]]></content:encoded>
  </item>
  <item>
    <title>Upcoming</title>
    <wp:post_id>51</wp:post_id>
    <wp:post_name>upcoming</wp:post_name>
    <wp:status>future</wp:status>
    <wp:post_date_gmt>2030-01-01 09:00:00</wp:post_date_gmt>
    <wp:post_type>post</wp:post_type>
    <content:encoded><![CDATA[<p>Soon</p>]]></content:encoded>
  </item>
  <item>
    <title>Case Study</title>
    <wp:post_id>60</wp:post_id>
    <wp:post_name>case-study</wp:post_name>
    <wp:status>pending</wp:status>
    <wp:post_type>portfolio</wp:post_type>
    <content:encoded><![CDATA[<p>Work</p>]]></content:encoded>
  </item>
  <item>
    <title>About Link</title>
    <wp:post_id>300</wp:post_id>
    <wp:post_type>nav_menu_item</wp:post_type>
    <wp:menu_order>1</wp:menu_order>
    <category domain="nav_menu" nicename="main-menu"><![CDATA[Main Menu]]></category>
    <wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value>post_type</wp:meta_value></wp:postmeta>
    <wp:postmeta><wp:meta_key>_menu_item_object_id</wp:meta_key><wp:meta_value>20</wp:meta_value></wp:postmeta>
  </item>
  <item>
    <title>Team Link</title>
    <wp:post_id>301</wp:post_id>
    <wp:post_type>nav_menu_item</wp:post_type>
    <wp:menu_order>2</wp:menu_order>
    <category domain="nav_menu" nicename="main-menu"><![CDATA[Main Menu]]></category>
    <wp:postmeta><wp:meta_key>_menu_item_type</wp:meta_key><wp:meta_value>post_type</wp:meta_value></wp:postmeta>
    <wp:postmeta><wp:meta_key>_menu_item_object_id</wp:meta_key><wp:meta_value>21</wp:meta_value></wp:postmeta>
    <wp:postmeta><wp:meta_key>_menu_item_menu_item_parent</wp:meta_key><wp:meta_value>300</wp:meta_value></wp:postmeta>
  </item>
</channel>
</rss>`

describe('fuller WordPress WXR parser & planners', () => {
  it('parses authors, term descriptions, attachment alt/caption, SEO, custom fields, comments, statuses, CPTs, and menus', () => {
    const parsed = parseWxr(SAMPLE_WXR)
    expect(parsed.authors.get('alice')).toEqual({ login: 'alice', email: 'alice@example.com', displayName: 'Alice Smith' })
    expect(parsed.categories.get('news')?.description).toBe('Latest company updates')
    expect(parsed.tagDescriptions.get('launch')).toBe('Product launch posts')
    expect(parsed.attachments[0]).toMatchObject({ altText: 'Studio sunset', caption: 'Sunset over the studio' })

    const hello = parsed.items.find(i => i.slug === 'hello-world')!
    expect(hello.authorLogin).toBe('alice')
    expect(hello.seo).toMatchObject({ seoTitle: 'Hello SEO Title', seoDescription: 'Hello meta description', focusKeyword: 'hello' })
    expect(hello.customFields).toEqual({ reading_level: 'beginner' })
    expect(hello.comments).toHaveLength(2) // pingback excluded
    expect(hello.comments[1]?.parentId).toBe('100')

    const secret = parsed.items.find(i => i.slug === 'secret')!
    expect(secret.visibility).toBe('password')
    expect(secret.password).toBe('open-sesame')

    const upcoming = parsed.items.find(i => i.slug === 'upcoming')!
    expect(upcoming.status).toBe('scheduled')

    const cpt = parsed.items.find(i => i.slug === 'case-study')!
    expect(cpt.postType).toBe('portfolio')
    expect(cpt.status).toBe('review')

    const slugs = resolveWordPressItemSlugs(parsed.items)
    const teamIdx = parsed.items.findIndex(i => i.postId === '21')
    expect(slugs[teamIdx]).toBe('about/team')

    const redirects = buildWordPressRedirects(parsed.items, slugs)
    expect(redirects).toContainEqual({ from: '/2024/05/12/hello-world', to: '/hello-world' })
    expect(redirects).toContainEqual({ from: '/?p=42', to: '/hello-world' })
    expect(redirects).toContainEqual({ from: '/?page_id=21', to: '/about/team' })

    const menus = buildWordPressMenus(parsed, slugs)
    expect(menus).toHaveLength(1)
    expect(menus[0]?.name).toBe('Main Menu')
    expect(menus[0]?.items[0]?.url).toBe('/about')
    expect(menus[0]?.items[0]?.children[0]?.url).toBe('/about/team')
  })
})
