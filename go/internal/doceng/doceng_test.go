package doceng

import (
	"archive/zip"
	"bytes"
	"strings"
	"testing"
)

func zipOf(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range files {
		w, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := w.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestExtractXlsx(t *testing.T) {
	data := zipOf(t, map[string]string{
		"xl/workbook.xml": `<workbook xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
<sheets><sheet name="销售数据" sheetId="1" r:id="rId1"/></sheets></workbook>`,
		"xl/_rels/workbook.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
<Relationship Id="rId1" Type="worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
		"xl/sharedStrings.xml": `<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
<si><t>产品</t></si><si><t>数量</t></si></sst>`,
		"xl/worksheets/sheet1.xml": `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>
<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row>
<row r="2"><c r="A2" t="inlineStr"><is><t>苹果</t></is></c><c r="B2"><v>42</v></c></row>
</sheetData></worksheet>`,
	})

	got, err := Extract("报表.xlsx", data)
	if err != nil {
		t.Fatal(err)
	}
	for _, want := range []string{"【销售数据】", "产品\t数量", "苹果\t42"} {
		if !strings.Contains(got, want) {
			t.Fatalf("应包含 %q，got %q", want, got)
		}
	}
}

func TestExtractPptx(t *testing.T) {
	data := zipOf(t, map[string]string{
		"ppt/slides/slide1.xml": `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<a:p><a:r><a:t>第一页标题</a:t></a:r></a:p></p:sld>`,
		"ppt/slides/slide2.xml": `<p:sld xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main">
<a:p><a:r><a:t>第二页标题</a:t></a:r></a:p></p:sld>`,
	})

	got, err := Extract("演示.pptx", data)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(got, "【第 1 页】\n第一页标题") || !strings.Contains(got, "【第 2 页】\n第二页标题") {
		t.Fatalf("幻灯片文本或顺序不正确，got %q", got)
	}
}

func TestExtractUnsupported(t *testing.T) {
	if _, err := Extract("旧格式.xls", []byte("not a zip")); err == nil {
		t.Fatal("不支持的格式应返回错误")
	}
}
