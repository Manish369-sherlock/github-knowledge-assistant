$baseUrl = "http://localhost:4000/api/repositories/search"
$repositoryId = "facebook/react"

$tests = @(
    @{
        Name = "1. Find updateReducerImpl definition"
        Query = "Where is updateReducerImpl defined?"
    },
    @{
        Name = "2. Function parameters"
        Query = "What parameters does updateReducerImpl accept?"
    },
    @{
        Name = "3. Reducer parameter"
        Query = "What does the reducer parameter do in updateReducerImpl?"
    },
    @{
        Name = "4. Pending updates"
        Query = "How does updateReducerImpl process pending updates?"
    },
    @{
        Name = "5. Null baseQueue"
        Query = "What happens when baseQueue is null?"
    },
    @{
        Name = "6. Function callers"
        Query = "Where is updateReducerImpl called?"
    },
    @{
        Name = "7. Update flow"
        Query = "Explain the update flow in updateReducerImpl."
    },
    @{
        Name = "8. Follow-up"
        Query = "What happens next?"
    },
    @{
        Name = "9. Follow-up reducer"
        Query = "What about the reducer?"
    },
    @{
        Name = "10. Unrelated question"
        Query = "How does React handle HTTP requests to external APIs?"
    }
)

$results = @()
$conversationHistory = @()

foreach ($test in $tests) {

    Write-Host ""
    Write-Host "==================================================" -ForegroundColor Cyan
    Write-Host $test.Name -ForegroundColor Yellow
    Write-Host "Question: $($test.Query)"
    Write-Host "==================================================" -ForegroundColor Cyan

    try {

        $body = @{
            repositoryId = $repositoryId
            query = $test.Query
            limit = 5
            conversationHistory = $conversationHistory
        } | ConvertTo-Json -Compress

        $response = Invoke-RestMethod `
            -Uri $baseUrl `
            -Method POST `
            -ContentType "application/json" `
            -Body $body

        Write-Host ""
        Write-Host "ANSWER:" -ForegroundColor Green
        Write-Host $response.answer

        Write-Host ""
        Write-Host "SOURCES:" -ForegroundColor Green

        $response.sources | Format-Table `
            path,
            chunkIndex,
            score,
            sourceScore,
            isPrimary

        $hasSourcesFooter =
            $response.answer -match "(?im)^Sources:"

        $results += [PSCustomObject]@{
            Test = $test.Name
            Success = $response.success
            ResultCount = $response.resultCount
            SourcesReturned = @($response.sources).Count
            AnswerHasSourcesFooter = $hasSourcesFooter
        }

        $conversationHistory += @(
            @{
                role = "user"
                content = $test.Query
            },
            @{
                role = "assistant"
                content = $response.answer
            }
        )

    }
    catch {

        Write-Host ""
        Write-Host "ERROR: $($_.Exception.Message)" -ForegroundColor Red

        $results += [PSCustomObject]@{
            Test = $test.Name
            Success = $false
            ResultCount = 0
            SourcesReturned = 0
            AnswerHasSourcesFooter = $false
        }
    }
}

Write-Host ""
Write-Host ""
Write-Host "==================================================" -ForegroundColor Magenta
Write-Host "EVALUATION SUMMARY" -ForegroundColor Magenta
Write-Host "==================================================" -ForegroundColor Magenta

$results | Format-Table -AutoSize
