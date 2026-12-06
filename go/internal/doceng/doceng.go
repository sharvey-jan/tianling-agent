// Package doceng 端侧文档解析：将常见办公文档抽取为纯文本。
// M1 支持 txt / md / csv / json / log / docx；PDF 规划经前端 pdf.js
// 抽取文本后走 IngestText 通道。
package doceng

import (
	"archive/zip"
	"bytes"
	"encoding/xml"
	"fmt"
	"io"
	"path/filepath"
	"strings"
)

// Extract 按文件扩展名分发解析，返回纯文本。
func Extract(name string, data []byte) (string, error) {
	switch strings.ToLower(filepath.Ext(name)) {
	case ".txt", ".md", ".markdown", ".csv", ".tsv", ".json", ".log", ".html", ".htm":
		return string(data), nil
	case ".docx":
		return ExtractDocx(data)
	default:
		return "", fmt.Errorf("暂不支持的格式 %s（当前支持 txt/md/csv/docx）", filepath.Ext(name))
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
