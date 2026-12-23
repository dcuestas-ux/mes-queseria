# Valida documentos B2MML contra los esquemas XSD oficiales de MESA (carpeta esquemas\b2mml\xsd), con el validador que
# trae Windows (.NET). No usa la red: el documento se lee sin DTD ni referencias de fuera, y los esquemas son locales.
# Uso: validar_b2mml.ps1 -Tipo OperationsPerformance archivo1.xml [archivo2.xml ...]
#      validar_b2mml.ps1 -Tipo OperationsSchedule -Leer programa.xml   (devuelve JSON con lo que pide, si es valido)
# Sale con 0 si todos son validos, 1 si alguno no, 2 si no se pudo preparar el esquema.
param(
    [Parameter(Mandatory = $true)][ValidateSet('OperationsPerformance', 'OperationsSchedule')][string]$Tipo,
    [switch]$Leer,
    [Parameter(Mandatory = $true, ValueFromRemainingArguments = $true)][string[]]$Archivos
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
$carpeta = Join-Path (Split-Path $PSScriptRoot -Parent) 'esquemas\b2mml\xsd'

$problemasDelEsquema = New-Object System.Collections.Generic.List[string]
try {
    $conjunto = New-Object System.Xml.Schema.XmlSchemaSet
    $conjunto.XmlResolver = New-Object System.Xml.XmlUrlResolver        # solo hay referencias a archivos de la carpeta
    $conjunto.add_ValidationEventHandler({ param($s, $e) if ($e.Severity -eq 'Error') { $problemasDelEsquema.Add($e.Message) } })
    $ajustes = New-Object System.Xml.XmlReaderSettings
    $ajustes.DtdProcessing = 'Prohibit'
    $lector = [System.Xml.XmlReader]::Create((Join-Path $carpeta "B2MML-$Tipo.xsd"), $ajustes)
    # [NullString]: PowerShell convierte $null en texto vacio, y entonces .NET exigiria un espacio de nombres vacio
    try { [void]$conjunto.Add([NullString]::Value, $lector) } finally { $lector.Close() }
    $conjunto.Compile()
} catch {
    Write-Output "ESQUEMA: no se pudo preparar: $($_.Exception.Message)"
    exit 2
}
if ($problemasDelEsquema.Count) { $problemasDelEsquema | Select-Object -First 10 | ForEach-Object { Write-Output "ESQUEMA: $_" }; exit 2 }

# Lo que pide un programa, ya validado: solo los campos que el MES usa
function Read-Programa($ruta) {
    $s = New-Object System.Xml.XmlReaderSettings
    $s.DtdProcessing = 'Prohibit'
    $s.XmlResolver = $null
    $doc = New-Object System.Xml.XmlDocument
    $doc.XmlResolver = $null
    $r = [System.Xml.XmlReader]::Create($ruta, $s)
    try { $doc.Load($r) } finally { $r.Close() }
    $ns = New-Object System.Xml.XmlNamespaceManager($doc.NameTable)
    $ns.AddNamespace('b', 'http://www.mesa.org/xml/B2MML')
    function Get-Texto($nodo, $camino) { $x = $nodo.SelectSingleNode($camino, $ns); if ($x) { $x.InnerText.Trim() } else { $null } }
    function Get-Textos($nodo, $camino) { @($nodo.SelectNodes($camino, $ns) | ForEach-Object { $_.InnerText.Trim() }) }
    $raiz = $doc.DocumentElement
    $peticiones = @($raiz.SelectNodes('b:OperationsRequest', $ns) | ForEach-Object {
        $p = $_
        $materiales = @($p.SelectNodes('.//b:MaterialRequirement', $ns) | ForEach-Object {
            @{ definicion = (Get-Texto $_ 'b:MaterialDefinitionID'); lote = (Get-Texto $_ 'b:MaterialLotID'); uso = (Get-Texto $_ 'b:MaterialUse')
               cantidad = (Get-Texto $_ 'b:Quantity/b:QuantityString'); unidad = (Get-Texto $_ 'b:Quantity/b:UnitOfMeasure') } })
        @{ id = (Get-Texto $p 'b:ID'); inicio = (Get-Texto $p 'b:StartTime'); fin = (Get-Texto $p 'b:EndTime'); prioridad = (Get-Texto $p 'b:Priority')
           inicios_de_tramo = @(Get-Textos $p './/b:SegmentRequirement/b:EarliestStartTime'); fines_de_tramo = @(Get-Textos $p './/b:SegmentRequirement/b:LatestEndTime')
           equipos = @(@(Get-Textos $p './/b:EquipmentRequirement/b:EquipmentID') + @(Get-Textos $p 'b:HierarchyScope/b:EquipmentID') + @(Get-Textos $raiz 'b:HierarchyScope/b:EquipmentID'))
           materiales = $materiales }
    })
    @{ id = (Get-Texto $raiz 'b:ID'); peticiones = $peticiones }
}

$mal = 0
foreach ($archivo in $Archivos) {
    $errores = New-Object System.Collections.Generic.List[string]
    $s = New-Object System.Xml.XmlReaderSettings
    $s.DtdProcessing = 'Prohibit'
    $s.XmlResolver = $null
    $s.ValidationType = 'Schema'
    $s.Schemas = $conjunto
    # sin esto, un elemento que el esquema no declara pasa con una simple advertencia
    $s.ValidationFlags = $s.ValidationFlags -bor [System.Xml.Schema.XmlSchemaValidationFlags]::ReportValidationWarnings
    $s.add_ValidationEventHandler({ param($o, $e) $errores.Add("linea $($e.Exception.LineNumber): $($e.Message)") })
    $raiz = $null
    try {
        $r = [System.Xml.XmlReader]::Create((Resolve-Path -LiteralPath $archivo).Path, $s)
        try { while ($r.Read()) { if ($null -eq $raiz -and $r.NodeType -eq 'Element') { $raiz = $r.LocalName } } } finally { $r.Close() }
        if ($raiz -ne $Tipo) { $errores.Add("la raiz es «$raiz» y se esperaba «$Tipo»") }
    } catch { $errores.Add("no es un XML que se pueda leer: $($_.Exception.Message)") }
    $nombre = Split-Path $archivo -Leaf
    if ($Leer) {
        # una sola respuesta en JSON, para que la lea el MES
        $respuesta = @{ valido = ($errores.Count -eq 0); errores = @($errores | Select-Object -First 8); programa = $null }
        if ($respuesta.valido) { $respuesta.programa = Read-Programa (Resolve-Path -LiteralPath $archivo).Path }
        Write-Output (ConvertTo-Json $respuesta -Depth 8 -Compress)
        exit 0
    }
    if ($errores.Count) {
        $mal = 1
        Write-Output "NO VALIDO: $nombre ($($errores.Count) problemas)"
        $errores | Select-Object -First 15 | ForEach-Object { Write-Output "  $_" }
    } else { Write-Output "VALIDO: $nombre" }
}
exit $mal
