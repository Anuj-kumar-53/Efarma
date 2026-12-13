import axios from 'axios';
import WEATHER_CONFIG from '../config/weatherConfig.js';

const WEATHER_CODE_DESCRIPTIONS = {
    0: 'Clear sky',
    1: 'Mainly clear',
    2: 'Partly cloudy',
    3: 'Overcast',
    45: 'Fog',
    48: 'Fog',
    51: 'Light drizzle',
    53: 'Moderate drizzle',
    55: 'Dense drizzle',
    56: 'Light freezing drizzle',
    57: 'Dense freezing drizzle',
    61: 'Slight rain',
    63: 'Moderate rain',
    65: 'Heavy rain',
    66: 'Light freezing rain',
    67: 'Heavy freezing rain',
    71: 'Slight snow fall',
    73: 'Moderate snow fall',
    75: 'Heavy snow fall',
    77: 'Snow grains',
    80: 'Slight rain showers',
    81: 'Moderate rain showers',
    82: 'Violent rain showers',
    85: 'Slight snow showers',
    86: 'Heavy snow showers',
    95: 'Thunderstorm',
    96: 'Thunderstorm with slight hail',
    99: 'Thunderstorm with heavy hail'
};

/**
 * Service for fetching and formatting weather data from Open-Meteo.
 */
class WeatherService {
    async getCurrentWeather(latitude, longitude) {
        try {
            const response = await axios.get(
                `${WEATHER_CONFIG.BASE_URL}${WEATHER_CONFIG.ENDPOINTS.CURRENT}`,
                {
                    params: {
                        latitude,
                        longitude,
                        current: 'temperature_2m,relative_humidity_2m,is_day,weather_code,wind_speed_10m',
                        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max',
                        temperature_unit: 'celsius',
                        wind_speed_unit: 'kmh',
                        timezone: 'auto'
                    },
                    timeout: 10000
                }
            );
            return this.formatCurrentWeather(response.data, latitude, longitude);
        } catch (error) {
            console.error('Weather API Error:', {
                message: error.message,
                status: error.response?.status,
                response: error.response?.data
            });
            throw new Error('Failed to fetch weather data');
        }
    }

    async getWeatherForecast(latitude, longitude, days = 7) {
        try {
            const forecastDays = Math.min(Math.max(parseInt(days, 10) || 7, 1), 16);
            const response = await axios.get(
                `${WEATHER_CONFIG.BASE_URL}${WEATHER_CONFIG.ENDPOINTS.FORECAST}`,
                {
                    params: {
                        latitude,
                        longitude,
                        daily: 'weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max,sunrise,sunset',
                        temperature_unit: 'celsius',
                        wind_speed_unit: 'kmh',
                        timezone: 'auto',
                        forecast_days: forecastDays
                    },
                    timeout: 10000
                }
            );
            return this.formatForecastData(response.data);
        } catch (error) {
            console.error('Forecast API Error:', {
                message: error.message,
                status: error.response?.status,
                response: error.response?.data
            });
            throw new Error('Failed to fetch weather forecast');
        }
    }

    formatCurrentWeather(data, lat, lon) {
        const current = data?.current;
        const daily = data?.daily;

        if (!current || !daily || !Array.isArray(daily.temperature_2m_max)) {
            throw new Error('Invalid weather data format received');
        }

        const dailyWeatherCode = daily.weather_code?.[0] ?? current.weather_code;

        return {
            location: { latitude: lat, longitude: lon },
            current: {
                temperature: Math.round(current.temperature_2m),
                windspeed: current.wind_speed_10m,
                weathercode: current.weather_code,
                description: this.getWeatherDescription(current.weather_code),
                humidity: current.relative_humidity_2m,
                isDay: current.is_day === 1,
                time: new Date(current.time)
            },
            today: {
                maxTemp: Math.round(daily.temperature_2m_max[0]),
                minTemp: Math.round(daily.temperature_2m_min[0]),
                precipitationChance: daily.precipitation_probability_max?.[0] ?? 0,
                description: this.getWeatherDescription(dailyWeatherCode)
            }
        };
    }

    formatForecastData(data) {
        const daily = data?.daily;
        if (!daily || !Array.isArray(daily.time)) {
            throw new Error('Invalid forecast data format received');
        }

        const forecast = daily.time.map((timeStr, i) => ({
            date: new Date(timeStr),
            maxTemp: Math.round(daily.temperature_2m_max[i]),
            minTemp: Math.round(daily.temperature_2m_min[i]),
            weathercode: daily.weather_code[i],
            description: this.getWeatherDescription(daily.weather_code[i]),
            precipitationChance: daily.precipitation_probability_max?.[i] ?? 0,
            sunrise: new Date(daily.sunrise[i]),
            sunset: new Date(daily.sunset[i])
        }));

        return {
            location: {
                latitude: data.latitude,
                longitude: data.longitude
            },
            forecast
        };
    }

    getWeatherDescription(weathercode) {
        return WEATHER_CODE_DESCRIPTIONS[weathercode] || 'Unknown weather condition';
    }
}

export default WeatherService;