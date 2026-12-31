import type {
	CustomizerDesign,
	CustomizerDocument,
	CustomizerDocumentV2,
	CustomizerFont,
	CustomizerMoney,
	CustomizerPicture,
	CustomizerPosition,
	CustomizerSetup,
	CustomizerSide,
	CustomizerTemplate,
	CustomizerUpload,
} from '../engine'
import { toMajor } from '../money'
import { BaseService, mediaUrl } from './base.service'
import { StoreFacts } from './facts'

type Picture = { url: string; width: number; height: number }
type Area = { x: number; y: number; width: number; height: number; radius: number }
type Align = 'left' | 'center' | 'right'

/** A font the editor offers, with the Google Fonts subsets its characters are checked against. */
export type CustomizerEditorFont = { key: string; family: string; subsets: string[]; source: 'theme' | 'print' }

/**
 * What a side or a position adds to one unit, in the store's currency: `amount` in major units for
 * the storefront's figures, `amountMinor` and `currency` as the engine adds them up. Null when free.
 */
export type CustomizerCharge = { amount: number; amountMinor: number; currency: string; display: string }

/** One side to design (D630), in its mockup's pixels. */
export type CustomizerEditorSide = {
	key: string
	label: string
	mockup: Picture
	/** Drawn above the design: the camera cut-out, the collar. */
	overlayUrl: string | null
	printArea: Area
	/** `bleedMm` is printed past every edge and trimmed off; words stay `safeMm` inside the edge. */
	printSize: { widthMm: number; heightMm: number; dpi: number; bleedMm: number; safeMm: number }
	/** The print file's pixels, bleed included: upload it at exactly this size, with `dpi`. */
	printPx: { width: number; height: number }
	/** Added when the design puts anything on the side. */
	charge: CustomizerCharge | null
	/** The side in another variant's colour, the same size as `mockup`. */
	variantMockups: { variantId: string; mockup: Picture }[]
}

export type CustomizerEditorTemplate = {
	id: string
	name: string
	side: string
	/** A transparent picture the print area's shape, drawn over it above everything, locked. */
	frame: Picture | null
	/** In the print area's coordinates, like layers. A photo box takes one photo, cropped to fill it. */
	photoSlots: { id: string; x: number; y: number; width: number; height: number }[]
	textSlots: {
		id: string
		x: number
		y: number
		width: number
		height: number
		font: CustomizerEditorFont
		color: string
		fontSize: number
		text: string
		maxChars: number
		align: Align
	}[]
}

/** A place words are engraved (D630), on its own photo, inside `box`, turned about its centre. */
export type CustomizerEditorPosition = {
	key: string
	label: string
	photo: Picture
	box: { x: number; y: number; width: number; height: number; rotation: number }
	maxLines: number
	/** Characters a line, counted in code points as the engine counts them. */
	maxChars: number
	fonts: CustomizerEditorFont[]
	align: Align
	ink: string
	charge: CustomizerCharge | null
	/** A place on the product's 3D model (ext/product-3d), or null. */
	anchor: string | null
}

/**
 * What a product's design editor draws and offers. `mode` says which: sides to design (`print`)
 * or words at positions (`engrave`). `version` is 1 for an engine before D630, whose one print
 * area reads as one side, `front`, with no bleed and no charge; send it a version 1 design.
 */
export type CustomizerEditor = {
	productId: string
	version: 1 | 2
	mode: 'print' | 'engrave'
	/** Sold only designed; false means it is sold plain too. */
	required: boolean
	sides: CustomizerEditorSide[]
	templates: CustomizerEditorTemplate[]
	positions: CustomizerEditorPosition[]
	/** One engraved position a design, or any of them. */
	multiplePositions: boolean
	tools: { upload: boolean; text: boolean; shapes: boolean; background: boolean; stickers: boolean }
	fonts: CustomizerEditorFont[]
	stickers: { id: number; url: string; width: number; height: number }[]
	/** A photo whose shorter side is below this is likely to print soft: warn, the engine still takes it. */
	minPhotoPx: number
	/** Shown before the shopper chooses a photo. */
	consent: string
	/** The first side's, for an editor of the first shape; null on an engraving. */
	mockup: Picture | null
	overlayUrl: string | null
	printArea: Area | null
	printSize: { widthMm: number; heightMm: number; dpi: number } | null
}

export type CustomizerFile = { uploadId: string; url: string; width: number; height: number; dpi: number | null }

export type CustomizerSavedDesign = { designId: string; previewUrl: string; charge: CustomizerCharge | null }

/** A side's or a position's file, by its key: `side` is the position's key for an engraving. */
export type CustomizerFileRef = { side: string; uploadId: string }

/**
 * A shopper's own design on a product (ext/customizer, D162, D630). Every URL goes through the
 * proxy path when one is set, so it is same-origin and a canvas that draws it can still be exported.
 */
export class CustomizerService extends BaseService {
	private readonly facts = new StoreFacts(this._fetch)

	/** Null when the product cannot be designed, or on any failure: the page draws without the editor. */
	async setup(productId: string | number): Promise<CustomizerEditor | null> {
		const plugins = await this.facts.plugins().catch(() => null)
		if (plugins && !plugins.has('customizer')) return null
		const path = `/x/customizer/products/${encodeURIComponent(String(productId))}`
		const s = await this.data<CustomizerSetup>(path).catch(() => null)
		if (!s) return null
		return toEditor(s)
	}

	/**
	 * A photo, or the finished preview or print file. `dpi` makes it a print file (D630): it must be a
	 * PNG, and the engine writes that resolution into it. The engine's refusal is thrown with its message.
	 */
	async upload(file: Blob, filename?: string, options: { dpi?: number } = {}): Promise<CustomizerFile> {
		const body = new FormData()
		body.append('file', file, filename)
		const query = options.dpi ? `?dpi=${encodeURIComponent(String(Math.round(options.dpi)))}` : ''
		const u = await this.data<CustomizerUpload>(`/x/customizer/uploads${query}`, { method: 'POST', body })
		return { uploadId: u.upload_id, url: media(u.url), width: u.width, height: u.height, dpi: u.dpi ?? null }
	}

	/**
	 * The document goes as it is: the order keeps it, and whatever renders the print reads it there.
	 * A version 1 design names its two files; a version 2 one names a print (printed sides only) and
	 * a preview for each side or position it puts anything on, and for no other.
	 */
	async saveDesign(
		design:
			| {
					productId: string | number
					variantId: string | number
					previewUploadId: string
					printUploadId: string
					document: CustomizerDocument
			  }
			| {
					productId: string | number
					variantId: string | number
					document: CustomizerDocumentV2
					prints?: CustomizerFileRef[]
					previews: CustomizerFileRef[]
			  },
	): Promise<CustomizerSavedDesign> {
		const refs = (r: CustomizerFileRef[] | undefined) => (r ?? []).map((f) => ({ side: f.side, upload_id: f.uploadId }))
		const files =
			'previews' in design
				? { prints: refs(design.prints), previews: refs(design.previews) }
				: { preview_upload_id: design.previewUploadId, print_upload_id: design.printUploadId }
		const d = await this.data<CustomizerDesign>('/x/customizer/designs', {
			method: 'POST',
			body: {
				product_id: Number(design.productId),
				variant_id: Number(design.variantId),
				...files,
				document: design.document,
			},
		})
		return { designId: d.design_id, previewUrl: media(d.preview_url), charge: chargeOf(d.charge) }
	}
}

const media = (url: string) => mediaUrl(url) ?? url

const picture = (p: CustomizerPicture): Picture => ({ ...p, url: media(p.url) })

/** A charge of nothing reads as none, so the storefront shows no "+₹0". */
export function chargeOf(m: CustomizerMoney | null | undefined): CustomizerCharge | null {
	if (!m || !m.amount_minor) return null
	return { amount: toMajor(m), amountMinor: m.amount_minor, currency: m.currency, display: m.display ?? '' }
}

const fontOf = (f: CustomizerFont): CustomizerEditorFont => ({
	key: f.key,
	family: f.family || f.key,
	subsets: Array.isArray(f.subsets) ? f.subsets : [],
	source: f.source === 'print' ? 'print' : 'theme',
})

/** The print file's pixels: round((mm + 2 × bleed) / 25.4 × dpi) each way, as the engine checks it. */
export const printPxOf = (s: { width_mm: number; height_mm: number; dpi: number; bleed_mm?: number }) => ({
	width: Math.round(((s.width_mm + 2 * (s.bleed_mm ?? 0)) / 25.4) * s.dpi),
	height: Math.round(((s.height_mm + 2 * (s.bleed_mm ?? 0)) / 25.4) * s.dpi),
})

function sideOf(s: CustomizerSide): CustomizerEditorSide {
	return {
		key: s.key,
		label: s.label,
		mockup: picture(s.mockup),
		overlayUrl: mediaUrl(s.overlay_url),
		printArea: s.print_area,
		printSize: {
			widthMm: s.print_size.width_mm,
			heightMm: s.print_size.height_mm,
			dpi: s.print_size.dpi,
			bleedMm: s.print_size.bleed_mm ?? 0,
			safeMm: s.print_size.safe_mm ?? 0,
		},
		printPx: s.print_px ?? printPxOf(s.print_size),
		charge: chargeOf(s.charge),
		variantMockups: (s.variant_mockups ?? []).map((v) => ({ variantId: String(v.variant_id), mockup: picture(v.mockup) })),
	}
}

function templateOf(t: CustomizerTemplate): CustomizerEditorTemplate {
	return {
		id: t.id,
		name: t.name,
		side: t.side,
		frame: t.frame ? picture(t.frame) : null,
		photoSlots: t.photo_slots ?? [],
		textSlots: (t.text_slots ?? []).map((b) => ({
			id: b.id,
			x: b.x,
			y: b.y,
			width: b.width,
			height: b.height,
			font: fontOf(b.font),
			color: b.color,
			fontSize: b.font_size,
			text: b.text ?? '',
			maxChars: b.max_chars,
			align: b.align ?? 'center',
		})),
	}
}

function positionOf(p: CustomizerPosition): CustomizerEditorPosition {
	return {
		key: p.key,
		label: p.label,
		photo: picture(p.photo),
		box: { ...p.box, rotation: p.box.rotation ?? 0 },
		maxLines: p.max_lines,
		maxChars: p.max_chars,
		fonts: (p.fonts ?? []).map(fontOf),
		align: p.align ?? 'center',
		ink: p.ink,
		charge: chargeOf(p.charge),
		anchor: p.anchor ?? null,
	}
}

/** The setup as the editor reads it. One of the first shape becomes one side, `front`. */
export function toEditor(s: CustomizerSetup): CustomizerEditor {
	const second = (s.version ?? 1) >= 2 && Array.isArray(s.sides)
	const sides = second
		? (s.sides ?? []).map(sideOf)
		: s.mockup && s.print_area && s.print_size
			? [
					sideOf({
						key: 'front',
						label: 'Front',
						mockup: s.mockup,
						overlay_url: s.overlay_url ?? null,
						print_area: s.print_area,
						print_size: { ...s.print_size, bleed_mm: 0, safe_mm: 0 },
						print_px: printPxOf({ ...s.print_size, bleed_mm: 0 }),
						charge: { amount_minor: 0, currency: '' },
						variant_mockups: [],
					}),
				]
			: []
	const first = sides[0] ?? null
	return {
		productId: String(s.product_id),
		version: second ? 2 : 1,
		mode: s.mode === 'engrave' ? 'engrave' : 'print',
		required: s.required !== false,
		sides,
		templates: (s.templates ?? []).map(templateOf),
		positions: (s.positions ?? []).map(positionOf),
		multiplePositions: s.multiple_positions === true,
		tools: s.tools,
		fonts: (s.fonts ?? []).map(fontOf),
		stickers: (s.stickers ?? []).map((k) => ({ ...k, url: media(k.url) })),
		minPhotoPx: s.min_photo_px,
		consent: s.consent,
		mockup: first ? first.mockup : null,
		overlayUrl: first ? first.overlayUrl : null,
		printArea: first ? first.printArea : null,
		printSize: first ? { widthMm: first.printSize.widthMm, heightMm: first.printSize.heightMm, dpi: first.printSize.dpi } : null,
	}
}

export const customizerService = new CustomizerService()
