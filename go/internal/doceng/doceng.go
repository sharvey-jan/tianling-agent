// Package doceng 端侧文档解析：将常见办公文档抽取为纯文本。
// 支持 txt / md / csv / json / log / docx / xlsx / pptx；PDF 规划经前端 pdf.js
// 抽取文本后走 IngestText 通道。
package doceng

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
)

// Extract 按文件扩展名分发解析，返回纯文本。
func Extract(name string, data []byte) (string, error) {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".log", ".html", ".htm":
		return string(data), nil
	case ".docx":
		return ExtractDocx(data)
	case ".xlsx", ".xlsm":
		return ExtractXlsx(data)
	case ".pptx":
		return ExtractPptx(data)
	case ".doc", ".ppt":
		return ExtractLegacy(data)
	default:
		return "", fmt.Errorf("暂不支持的格式 %s（当前支持 txt/md/csv/docx/doc/xlsx/pptx/ppt/pdf/rtf）", filepath.Ext(name))
	}
}

// ExtractDocx 解析 docx（zip 内 word/document.xml），按段落还原文本。
func ExtractDocx(data []byte) (string, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return "", fmt.Errorf("docx 解压失败: %w", err)
	}
	var docXML []byte
	for _, f := range zr.File {
		if f.Name == "word/document.xml" {
			rc, err := f.Open()
			if err != nil {
				return "", err
			}
			docXML, err = io.ReadAll(rc)
			rc.Close()
			if err != nil {
				return "", err
			}
			break
		}
	}
	if docXML == nil {
		return "", fmt.Errorf("docx 中未找到 document.xml")
	}
	return extractXMLText(docXML), nil
}

// extractXMLText 从 OOXML 中提取文本：w:p 结束记为换行，w:tab 记为制表符。
func extractXMLText(data []byte) string {
	dec := xml.NewDecoder(bytes.NewReader(data))
	dec.Strict = false
	var sb strings.Builder
	depthParagraph := false
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			switch t.Name.Local {
			case "p":
				depthParagraph = true
			case "tab":
				sb.WriteString("\t")
			case "br":
				sb.WriteString("\n")
			}
		case xml.EndElement:
			if t.Name.Local == "p" && depthParagraph {
				sb.WriteString("\n")
				depthParagraph = false
			}
		case xml.CharData:
			if depthParagraph {
				sb.Write(t)
			}
		}
	}
	return sb.String()
}

// ExtractXlsx 解析 xlsx/xlsm：读取共享字符串与各工作表，按行输出制表符分隔的文本。
func ExtractXlsx(data []byte) (string, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return "", fmt.Errorf("xlsx 解压失败: %w", err)
	}
	files := make(map[string]*zip.File, len(zr.File))
	for _, f := range zr.File {
		files[f.Name] = f
	}
	shared := parseSharedStrings(readZipFile(files["xl/sharedStrings.xml"]))
	sheets := workbookSheets(readZipFile(files["xl/workbook.xml"]), readZipFile(files["xl/_rels/workbook.xml.rels"]))
	if len(sheets) == 0 {
		// workbook 结构缺失时按文件名回退（sheet1.xml、sheet2.xml…）
		for name := range files {
			if strings.HasPrefix(name, "xl/worksheets/sheet") && strings.HasSuffix(name, ".xml") {
				sheets = append(sheets, sheetRef{Path: name})
			}
		}
		sort.Slice(sheets, func(i, j int) bool { return sheets[i].Path < sheets[j].Path })
	}

	var sb strings.Builder
	for i, sh := range sheets {
		content := readZipFile(files[normalizeSheetPath(sh.Path)])
		if len(content) == 0 {
			continue
		}
		text := extractWorksheet(content, shared)
		if strings.TrimSpace(text) == "" {
			continue
		}
		if sb.Len() > 0 {
			sb.WriteString("\n\n")
		}
		name := sh.Name
		if name == "" {
			name = fmt.Sprintf("工作表 %d", i+1)
		}
		fmt.Fprintf(&sb, "【%s】\n%s", name, text)
	}
	if strings.TrimSpace(sb.String()) == "" {
		return "", fmt.Errorf("xlsx 中没有可读取的文本")
	}
	return sb.String(), nil
}

type sheetRef struct {
	Name string
	Path string
}

func readZipFile(f *zip.File) []byte {
	if f == nil {
		return nil
	}
	rc, err := f.Open()
	if err != nil {
		return nil
	}
	defer rc.Close()
	b, err := io.ReadAll(rc)
	if err != nil {
		return nil
	}
	return b
}

// normalizeSheetPath 补全工作表路径：workbook 关系里的 Target 相对 xl/。
func normalizeSheetPath(p string) string {
	p = strings.TrimPrefix(strings.TrimSpace(p), "/")
	if p == "" || strings.HasPrefix(p, "xl/") {
		return p
	}
	return "xl/" + p
}

func workbookSheets(workbook, rels []byte) []sheetRef {
	if len(workbook) == 0 {
		return nil
	}
	var wb struct {
		Sheets []struct {
			Name string `xml:"name,attr"`
			RID  string `xml:"id,attr"`
		} `xml:"sheets>sheet"`
	}
	if err := xml.Unmarshal(workbook, &wb); err != nil {
		return nil
	}
	relMap := map[string]string{}
	if len(rels) > 0 {
		var rel struct {
			Items []struct {
				ID     string `xml:"Id,attr"`
				Target string `xml:"Target,attr"`
			} `xml:"Relationship"`
		}
		if xml.Unmarshal(rels, &rel) == nil {
			for _, it := range rel.Items {
				relMap[it.ID] = it.Target
			}
		}
	}
	out := make([]sheetRef, 0, len(wb.Sheets))
	for i, s := range wb.Sheets {
		path := relMap[s.RID]
		if path == "" {
			path = fmt.Sprintf("xl/worksheets/sheet%d.xml", i+1)
		}
		out = append(out, sheetRef{Name: s.Name, Path: path})
	}
	return out
}

// parseSharedStrings 读取 sst 中的共享字符串（含富文本 run）。
func parseSharedStrings(data []byte) []string {
	if len(data) == 0 {
		return nil
	}
	dec := xml.NewDecoder(bytes.NewReader(data))
	dec.Strict = false
	var out []string
	var cur strings.Builder
	inSI, inT := false, false
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			switch t.Name.Local {
			case "si":
				inSI = true
				cur.Reset()
			case "t":
				inT = inSI
			}
		case xml.EndElement:
			switch t.Name.Local {
			case "t":
				inT = false
			case "si":
				if inSI {
					out = append(out, cur.String())
					inSI = false
				}
			}
		case xml.CharData:
			if inSI && inT {
				cur.Write(t)
			}
		}
	}
	return out
}

// extractWorksheet 把工作表还原为制表符分隔的行文本；共享字符串与内联字符串都支持。
func extractWorksheet(data []byte, shared []string) string {
	dec := xml.NewDecoder(bytes.NewReader(data))
	dec.Strict = false
	var lines []string
	var row []string
	var cell strings.Builder
	cellType := ""
	col := -1
	inCell, inValue, inInline := false, false, false
	flushRow := func() {
		if len(row) > 0 {
			lines = append(lines, strings.Join(row, "\t"))
			row = nil
		}
	}
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			switch t.Name.Local {
			case "row":
				row = row[:0]
			case "c":
				inCell = true
				cell.Reset()
				cellType = ""
				col = -1
				for _, a := range t.Attr {
					switch a.Name.Local {
					case "t":
						cellType = a.Value
					case "r":
						col = columnIndex(a.Value)
					}
				}
			case "v":
				if inCell {
					inValue = true
				}
			case "t":
				if inCell {
					inInline = true
				}
			}
		case xml.EndElement:
			switch t.Name.Local {
			case "v":
				inValue = false
			case "t":
				inInline = false
			case "c":
				val := strings.TrimSpace(cell.String())
				if cellType == "s" {
					if n, err := strconv.Atoi(val); err == nil && n >= 0 && n < len(shared) {
						val = shared[n]
					}
				}
				if col >= 0 {
					for len(row) <= col {
						row = append(row, "")
					}
					row[col] = val
				} else if val != "" {
					row = append(row, val)
				}
				inCell = false
			case "row":
				flushRow()
			}
		case xml.CharData:
			if inCell && (inValue || inInline) {
				cell.Write(t)
			}
		}
	}
	flushRow()
	return strings.Join(lines, "\n")
}

// columnIndex 把单元格引用（如 "AB12"）还原为零基列号。
func columnIndex(ref string) int {
	n := 0
	for _, r := range ref {
		switch {
		case r >= 'A' && r <= 'Z':
			n = n*26 + int(r-'A') + 1
		case r >= 'a' && r <= 'z':
			n = n*26 + int(r-'a') + 1
		default:
			if n == 0 {
				return -1
			}
			return n - 1
		}
	}
	if n == 0 {
		return -1
	}
	return n - 1
}

// ExtractPptx 解析 pptx：按页码顺序抽取每页文本。
func ExtractPptx(data []byte) (string, error) {
	zr, err := zip.NewReader(bytes.NewReader(data), int64(len(data)))
	if err != nil {
		return "", fmt.Errorf("pptx 解压失败: %w", err)
	}
	var names []string
	for _, f := range zr.File {
		if strings.HasPrefix(f.Name, "ppt/slides/slide") && strings.HasSuffix(f.Name, ".xml") {
			names = append(names, f.Name)
		}
	}
	sort.Slice(names, func(i, j int) bool { return slideNumber(names[i]) < slideNumber(names[j]) })
	if len(names) == 0 {
		return "", fmt.Errorf("pptx 中未找到幻灯片")
	}
	// 用文件名到 zip 条目的映射避免重复查找
	byName := make(map[string]*zip.File, len(zr.File))
	for _, f := range zr.File {
		byName[f.Name] = f
	}
	var sb strings.Builder
	page := 0
	for _, name := range names {
		text := extractPptSlide(readZipFile(byName[name]))
		if strings.TrimSpace(text) == "" {
			continue
		}
		page++
		if sb.Len() > 0 {
			sb.WriteString("\n\n")
		}
		fmt.Fprintf(&sb, "【第 %d 页】\n%s", page, text)
	}
	if page == 0 {
		return "", fmt.Errorf("pptx 中没有可读取的文本")
	}
	return sb.String(), nil
}

func slideNumber(name string) int {
	base := strings.TrimSuffix(filepath.Base(name), ".xml")
	n, _ := strconv.Atoi(strings.TrimPrefix(base, "slide"))
	return n
}

// extractPptSlide 抽取单页幻灯片中的文本：a:t 为文本，a:p 结束换行。
func extractPptSlide(data []byte) string {
	if len(data) == 0 {
		return ""
	}
	dec := xml.NewDecoder(bytes.NewReader(data))
	dec.Strict = false
	var sb strings.Builder
	inText := false
	for {
		tok, err := dec.Token()
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			if t.Name.Local == "t" {
				inText = true
			}
		case xml.EndElement:
			switch t.Name.Local {
			case "t":
				inText = false
			case "p":
				sb.WriteString("\n")
			}
		case xml.CharData:
			if inText {
				sb.Write(t)
			}
		}
	}
	return strings.TrimSpace(sb.String())
}
