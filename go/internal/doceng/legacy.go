// 旧版办公格式解析（尽力而为）：.doc / .ppt 是 OLE2 复合二进制，无公开轻量
// 解析依赖，这里用「可读文本段提取」启发式——Word/PPT 97+ 把正文以 UTF-16LE
// 存储在文档流中，扫描二进制中的连续可读 UTF-16LE 片段即可还原主体正文；
// 英文与数字还会以 ASCII 明文出现，一并提取。个别内嵌对象可能带少量噪声。
// RTF（含 GBK 中文）由前端解析，见 web/src/utils/rtf.ts。

package doceng

import (
	"fmt"
	"strings"
	"unicode"
)

// ExtractLegacy 解析旧版 .doc / .ppt（OLE2 二进制），尽力提取正文文本。
func ExtractLegacy(data []byte) (string, error) {
	if len(data) < 8 {
		return "", fmt.Errorf("文件内容为空或过小")
	}
	var runs []string
	seen := map[string]bool{}
	for _, r := range utf16Runs(data) {
		addRun(&runs, seen, r)
	}
	for _, r := range asciiRuns(data) {
		addRun(&runs, seen, r)
	}
	if len(runs) == 0 {
		return "", fmt.Errorf("未能从文档中提取到文字（可能是扫描件或空文档）")
	}
	return strings.Join(runs, "\n"), nil
}

// addRun 过滤噪声段后追加（UTF-16 与 ASCII 扫描可能重叠命中同一段文本，去重）。
func addRun(out *[]string, seen map[string]bool, r string) {
	r = strings.TrimSpace(r)
	// 段内至少含一个 CJK/字母/数字才算正文（剔除符号噪声）
	if len([]rune(r)) < minRunLen || !hasContent(r) || seen[r] {
		return
	}
	seen[r] = true
	*out = append(*out, r)
}

// minRunLen 低于该长度的文本段视为噪声丢弃。
const minRunLen = 4

// hasContent 文本段是否含实质字符（字母/数字/CJK）。
func hasContent(s string) bool {
	for _, r := range s {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || isCJK(r) {
			return true
		}
	}
	return false
}

func isCJK(r rune) bool {
	return (r >= 0x4E00 && r <= 0x9FFF) || (r >= 0x3400 && r <= 0x4DBF) || (r >= 0x3000 && r <= 0x303F)
}

// utf16Runs 把字节流按 UTF-16LE 解读（偶偏移对齐：OLE2 流按 512 字节扇区对齐，
// 正文段几乎总是落在偶偏移上），提取连续可读字符段。
// 过滤：把 8 位 ASCII 误读成 UTF-16 时，每个 rune 的高低两个字节都是 ASCII 可打印
// 字符，占比接近 100%；真实中文（UTF-16 编码）远低于这个比例。占比超过 3/4 的段
// 判为乱码整段丢弃。
func utf16Runs(data []byte) []string {
	var out []string
	var cur strings.Builder
	total, bothASCII := 0, 0
	flush := func() {
		s := cur.String()
		isGarbage := total > 0 && bothASCII*4 > total*3
		if strings.TrimSpace(s) != "" && !isGarbage {
			out = append(out, s)
		}
		cur.Reset()
		total, bothASCII = 0, 0
	}
	for i := 0; i+1 < len(data); i += 2 {
		r := rune(uint16(data[i]) | uint16(data[i+1])<<8)
		if isPrintableRune(r) {
			total++
			if isASCIIByte(r&0xFF) && isASCIIByte(r>>8) {
				bothASCII++
			}
			cur.WriteRune(r)
		} else {
			flush()
		}
	}
	flush()
	return out
}

func isASCIIByte(b rune) bool { return b >= 0x20 && b <= 0x7E }

// asciiRuns 提取连续可打印 ASCII 段（英文文档、数字与代号）。
func asciiRuns(data []byte) []string {
	var out []string
	var cur strings.Builder
	flush := func() {
		if s := cur.String(); strings.TrimSpace(s) != "" {
			out = append(out, s)
		}
		cur.Reset()
	}
	for _, b := range data {
		if b >= 0x20 && b < 0x7F {
			cur.WriteByte(b)
		} else {
			flush()
		}
	}
	flush()
	return out
}

// isPrintableRune UTF-16 解读下是否为「看起来是正文」的字符：
// 常用 CJK、全角标点、ASCII 区、常见排版空白；其余（控制符/私有区等）视为分隔。
func isPrintableRune(r rune) bool {
	switch {
	case r == '\t' || r == '\n' || r == '\r':
		return true
	case r >= 0x20 && r < 0x7F: // ASCII 可打印
		return true
	case isCJK(r):
		return true
	case r >= 0xFF00 && r <= 0xFFEF: // 全角标点/字母
		return true
	case r >= 0x2000 && r <= 0x206F: // 通用标点（— … 等）
		return true
	case r >= 0x2018 && r <= 0x201D: // 弯引号
		return true
	default:
		return false
	}
}
